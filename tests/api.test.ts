import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { APP_VERSION, isLocalRequest, MatchdayServer } from "../src/api";
import { hashAccessPassword, randomTokenSecret } from "../src/auth";
import type { ObsConfig } from "../src/config";
import type { ObsLaunchResult } from "../src/obs-launcher";
import type { TailscaleStatus } from "../src/tailscale";
import { MatchdayStore } from "../src/store";
import { TxtWriter } from "../src/writer";

const SECRET = randomTokenSecret();
const PIN = "246810";
const ACCESS_PIN_HASH = hashAccessPassword(PIN);

interface TestHarness {
  dir: string;
  dbPath: string;
  outputDir: string;
  app: MatchdayServer;
  baseUrl: string;
  localCheck: (request: Request) => boolean;
  store: MatchdayStore;
  writer: TxtWriter;
  stop: () => Promise<void>;
}

async function startApp(options: {
  local?: boolean;
  useRealLocalCheck?: boolean;
  obs?: ObsConfig;
  launchObsProcess?: (configuredPath?: string) => ObsLaunchResult;
  focusObsProcess?: () => boolean;
  getTailscaleStatus?: (port: number) => Promise<TailscaleStatus>;
  setTailscaleFunnel?: (port: number, enabled: boolean) => Promise<TailscaleStatus>;
} = {}): Promise<TestHarness> {
  const dir = mkdtempSync(join(tmpdir(), "mc-api-"));
  const dbPath = join(dir, "matchday.db");
  const outputDir = join(dir, "obs");
  const config = {
    configPath: join(dir, "config.json"),
    exeDir: dir,
    outputDir,
    files: {
      homeName: "Home Name.txt",
      homeScore: "Home Score.txt",
      awayName: "Away Name.txt",
      awayScore: "Away Score.txt",
      clock: "Clock.txt",
    },
    openBrowserOnStart: false,
    port: 0,
    bind: "127.0.0.1",
    obs: options.obs,
    accessPinHash: ACCESS_PIN_HASH,
    tokenSecret: SECRET,
    tokenTtlMs: 60_000,
  } as const;
  const { store } = MatchdayStore.open(dbPath);
  const writer = new TxtWriter(outputDir);
  const localCheck = () => options.local ?? false;
  const app = new MatchdayServer({
    config,
    store,
    writer,
    localCheck: options.useRealLocalCheck ? undefined : localCheck,
    launchObsProcess: options.launchObsProcess,
    focusObsProcess: options.focusObsProcess,
    getTailscaleStatus: options.getTailscaleStatus,
    setTailscaleFunnel: options.setTailscaleFunnel,
  });
  const server = app.start(0);
  const baseUrl = `http://127.0.0.1:${server.port}`;
  return {
    dir,
    dbPath,
    outputDir,
    app,
    baseUrl,
    localCheck,
    store,
    writer,
    stop: async () => {
      await app.stop();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function login(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: PIN }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { token: string };
  return body.token;
}

test("health devolve resposta mínima sem autenticação e detalhes completos quando autenticado", async () => {
  const harness = await startApp();
  try {
    const unauthResponse = await fetch(`${harness.baseUrl}/api/health`);
    assert.equal(unauthResponse.status, 200);
    const unauthBody = (await unauthResponse.json()) as Record<string, unknown>;
    assert.deepEqual(unauthBody, { status: "ok", version: APP_VERSION });
    assert.equal("obs" in unauthBody, false);
    assert.equal("port" in unauthBody, false);
    assert.equal("uptime" in unauthBody, false);
    assert.equal("stateVersion" in unauthBody, false);

    const token = await login(harness.baseUrl);
    const authResponse = await fetch(`${harness.baseUrl}/api/health`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(authResponse.status, 200);
    const authBody = (await authResponse.json()) as Record<string, unknown>;
    assert.equal(authBody.status, "ok");
    assert.equal(authBody.version, APP_VERSION);
    assert.equal(authBody.stateVersion, null);
    assert.equal(authBody.filesOk, true);
    assert.ok(Number.isFinite(authBody.serverNowMs));
    assert.ok(Number.isFinite(authBody.uptime));
    assert.ok(typeof authBody.port === "number");
    assert.ok(authBody.obs && typeof authBody.obs === "object");
  } finally {
    await harness.stop();
  }
});

test("logs protegidos mostram eventos com hora, tipo e nível", async () => {
  const harness = await startApp({ local: true });
  try {
    assert.equal((await fetch(`${harness.baseUrl}/api/logs`)).status, 401);
    const token = await login(harness.baseUrl);
    const initial = await fetch(`${harness.baseUrl}/api/logs?limit=10`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(initial.status, 200);
    const initialBody = await initial.json() as {
      logs: Array<{ at: string; category: string; level: string; message: string }>;
    };
    assert.ok(initialBody.logs.length > 0);
    assert.ok(initialBody.logs.every((entry) => entry.at && entry.category && entry.level && entry.message));
    assert.ok(initialBody.logs.every((entry) => Number.isFinite(Date.parse(entry.at))));
    assert.ok(initialBody.logs.some((entry) => entry.category === "system"));

    await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ homeTeam: "HOME", awayTeam: "AWAY" }),
    });
    const afterSetup = await fetch(`${harness.baseUrl}/api/logs?limit=200`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const afterSetupBody = await afterSetup.json() as { logs: Array<{ category: string; message: string }> };
    assert.ok(afterSetupBody.logs.some((entry) => entry.category === "match" && entry.message.includes("HOME")));
  } finally {
    await harness.stop();
  }
});

test("logs aceitam filtros e exportação autenticada", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ homeTeam: "CASA", awayTeam: "FORA" }),
    });

    const filtered = await fetch(`${harness.baseUrl}/api/logs?category=match&q=CASA`, { headers });
    assert.equal(filtered.status, 200);
    const filteredBody = await filtered.json() as { total: number; logs: Array<{ category: string; message: string }> };
    assert.equal(filteredBody.total, 1);
    assert.equal(filteredBody.logs[0]?.category, "match");
    assert.match(filteredBody.logs[0]?.message ?? "", /CASA/);

    const exportResponse = await fetch(`${harness.baseUrl}/api/logs/export?category=match`, { headers });
    assert.equal(exportResponse.status, 200);
    assert.match(exportResponse.headers.get("content-type") ?? "", /text\/plain/);
    assert.match(await exportResponse.text(), /CASA/);

    assert.equal((await fetch(`${harness.baseUrl}/api/logs?level=invalid`, { headers })).status, 400);
  } finally {
    await harness.stop();
  }
});

test("health expõe OBS e a cena falha de forma isolada quando está desativado", async () => {
  const harness = await startApp();
  try {
    const token = await login(harness.baseUrl);
    const health = await (await fetch(`${harness.baseUrl}/api/health`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json() as {
      obs: {
        enabled: boolean;
        connected: boolean;
        previewProjector: { monitorIndex: number };
        previewProjectorOpen: boolean | null;
      };
    };
    assert.equal(health.obs.enabled, false);
    assert.equal(health.obs.connected, false);
    assert.equal(health.obs.previewProjector.monitorIndex, 1);
    assert.equal(health.obs.previewProjectorOpen, null);

    const response = await fetch(`${harness.baseUrl}/api/obs/scene`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ sceneKey: "goal" }),
    });
    assert.equal(response.status, 503);
    const preview = await fetch(`${harness.baseUrl}/api/obs/preview-projector`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    });
    assert.equal(preview.status, 503);
  } finally {
    await harness.stop();
  }
});

test("configuração OBS pode ser alterada e testada pela webapp", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    const initial = await fetch(`${harness.baseUrl}/api/obs/settings`, { headers });
    assert.equal(initial.status, 200);
    const initialBody = await initial.json() as { settings: { passwordSet: boolean; port: number } };
    assert.equal(initialBody.settings.passwordSet, false);
    assert.equal(initialBody.settings.port, 4455);

    const saved = await fetch(`${harness.baseUrl}/api/obs/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        enabled: false,
        host: "192.168.1.20",
        backupHost: "192.168.1.21",
        port: 4456,
        password: "secret",
        scenes: {
          matchscore: "MATCH",
          goal: "GOAL",
          sponsors: "SPONSORS",
          music: "MUSIC",
          lineup: "LINEUP",
        },
        sceneLabels: { music: "Initial music", lineup: "Starting line-up" },
        previewProjector: { enabled: true, monitorIndex: 1, autoOpen: true },
      }),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as {
      settings: {
        host: string;
        backupHost?: string;
        port: number;
        passwordSet: boolean;
        scenes: Record<string, string>;
        sceneLabels: Record<string, string>;
        previewProjector: { enabled: boolean; monitorIndex: number; autoOpen: boolean };
      };
      obs: { enabled: boolean };
    };
    assert.equal(savedBody.settings.host, "192.168.1.20");
    assert.equal(savedBody.settings.backupHost, "192.168.1.21");
    assert.equal(savedBody.settings.port, 4456);
    assert.equal(savedBody.settings.passwordSet, true);
    assert.equal(savedBody.settings.scenes.music, "MUSIC");
    assert.equal(savedBody.settings.scenes.lineup, "LINEUP");
    assert.equal(savedBody.settings.sceneLabels.lineup, "Starting line-up");
    assert.deepEqual(savedBody.settings.previewProjector, { enabled: true, monitorIndex: 1, autoOpen: true });
    assert.equal(savedBody.obs.enabled, false);

    const persisted = JSON.parse(readFileSync(join(harness.dir, "config.json"), "utf8")) as {
      obs: { host: string; backupHost?: string; port: number; password: string };
    };
    assert.equal(persisted.obs.host, "192.168.1.20");
    assert.equal(persisted.obs.backupHost, "192.168.1.21");
    assert.equal(persisted.obs.port, 4456);
    assert.equal(persisted.obs.password, "secret");

    const testConnection = await fetch(`${harness.baseUrl}/api/obs/test`, { method: "POST", headers });
    assert.equal(testConnection.status, 503);
  } finally {
    await harness.stop();
  }
});

test("abrir OBS é uma rota autenticada e não duplica a lógica do launcher", async () => {
  let requestedPath: string | undefined;
  const harness = await startApp({
    obs: {
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "",
      executablePath: "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe",
      scenes: { matchscore: "Match score" },
      sceneLabels: {},
      previewProjector: { enabled: true, monitorIndex: 1, autoOpen: false },
    },
    launchObsProcess: (configuredPath) => {
      requestedPath = configuredPath;
      return { alreadyRunning: false, executablePath: configuredPath || "obs64.exe" };
    },
  });
  try {
    assert.equal((await fetch(`${harness.baseUrl}/api/obs/launch`, { method: "POST" })).status, 401);
    const token = await login(harness.baseUrl);
    const response = await fetch(`${harness.baseUrl}/api/obs/launch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { alreadyRunning: boolean; executablePath: string };
    assert.equal(body.alreadyRunning, false);
    assert.equal(body.executablePath, "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe");
    assert.equal(requestedPath, body.executablePath);
  } finally {
    await harness.stop();
  }
});

test("recuperar ligação OBS exige autenticação e devolve o estado atual", async () => {
  const harness = await startApp();
  try {
    assert.equal((await fetch(`${harness.baseUrl}/api/obs/retry`, { method: "POST" })).status, 401);
    const token = await login(harness.baseUrl);
    const response = await fetch(`${harness.baseUrl}/api/obs/retry`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 503);
    const body = await response.json() as { obs: { enabled: boolean } };
    assert.equal(body.obs.enabled, false);
  } finally {
    await harness.stop();
  }
});

test("focar a janela OBS é autenticado e reporta quando a janela existe", async () => {
  let focused = false;
  const harness = await startApp({ focusObsProcess: () => { focused = true; return true; } });
  try {
    const token = await login(harness.baseUrl);
    const response = await fetch(`${harness.baseUrl}/api/obs/focus`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 200);
    assert.equal(focused, true);
    const body = await response.json() as { focused: boolean };
    assert.equal(body.focused, true);
  } finally {
    await harness.stop();
  }
});

test("auth: PIN errado 401, correto dá token; rotas privadas exigem token", async () => {
  const harness = await startApp();
  try {
    const bad = await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "000000" }),
    });
    assert.equal(bad.status, 401);

    const unauthorized = await fetch(`${harness.baseUrl}/api/state`);
    assert.equal(unauthorized.status, 401);

    const token = await login(harness.baseUrl);
    assert.ok(token.length > 20);
    // Query-string credentials are reserved for EventSource, which cannot set
    // the Authorization header. Other endpoints must not accept them.
    const queryToken = await fetch(`${harness.baseUrl}/api/state?token=${encodeURIComponent(token)}`);
    assert.equal(queryToken.status, 401);
    const state = await fetch(`${harness.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(state.status, 200);
    assert.equal(state.headers.get("x-frame-options"), "DENY");
    assert.equal(state.headers.get("x-content-type-options"), "nosniff");
    const body = (await state.json()) as { state: unknown; setupAllowed: boolean; clockSeconds: number };
    assert.equal(body.state, null);
    assert.equal(body.setupAllowed, false);
    assert.equal(body.clockSeconds, 0);
  } finally {
    await harness.stop();
  }
});

test("rate limit reinicia depois da janela de tentativas", async () => {
  const harness = await startApp();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`${harness.baseUrl}/api/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "errada" }),
      });
      assert.equal(response.status, 401);
    }
    const locked = await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "errada" }),
    });
    assert.equal(locked.status, 429);

    now += 60_001;
    assert.equal(await (await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: PIN }),
    })).status, 200);
  } finally {
    Date.now = originalNow;
    await harness.stop();
  }
});

test("setup é bloqueado fora do PC local e funciona localmente", async () => {
  const remote = await startApp({ local: false });
  try {
    const token = await login(remote.baseUrl);
    const blocked = await fetch(`${remote.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ homeTeam: "HOME TEAM", awayTeam: "AWAY TEAM" }),
    });
    assert.equal(blocked.status, 403);
  } finally {
    await remote.stop();
  }

  const local = await startApp({ local: true });
  try {
    const token = await login(local.baseUrl);
    const response = await fetch(`${local.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ homeTeam: "  Home Team ", awayTeam: "away team" }),
    });
    assert.equal(response.status, 200);
    const snapshot = (await response.json()) as { state: { homeTeam: string; awayTeam: string; version: number } };
    assert.equal(snapshot.state.homeTeam, "HOME TEAM");
    assert.equal(snapshot.state.awayTeam, "AWAY TEAM");
    assert.equal(snapshot.state.version, 1);

    assert.equal(readFileSync(join(local.outputDir, "Home Name.txt"), "utf8"), "HOME TEAM");
    assert.equal(readFileSync(join(local.outputDir, "Away Name.txt"), "utf8"), "AWAY TEAM");
    assert.equal(readFileSync(join(local.outputDir, "Home Score.txt"), "utf8"), "0");
  } finally {
    await local.stop();
  }
});

test("comandos atualizam estado, ficheiros e versão; 409 em versão desatualizada", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ homeTeam: "A", awayTeam: "B" }),
    });

    const score = await fetch(`${harness.baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 1, action: { type: "SCORE", side: "home", delta: 1 } }),
    });
    assert.equal(score.status, 200);
    const scored = (await score.json()) as { state: { homeScore: number; version: number } };
    assert.equal(scored.state.homeScore, 1);
    assert.equal(scored.state.version, 2);
    assert.equal(readFileSync(join(harness.outputDir, "Home Score.txt"), "utf8"), "1");

    const stale = await fetch(`${harness.baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 1, action: { type: "SCORE", side: "away", delta: 1 } }),
    });
    assert.equal(stale.status, 409);
    const conflict = (await stale.json()) as { snapshot: { state: { homeScore: number; version: number } } };
    assert.equal(conflict.snapshot.state.homeScore, 1);
    assert.equal(conflict.snapshot.state.version, 2);

    const undo = await fetch(`${harness.baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 2, action: { type: "UNDO" } }),
    });
    assert.equal(undo.status, 200);
    const undone = (await undo.json()) as { state: { homeScore: number; version: number } };
    assert.equal(undone.state.homeScore, 0);
    assert.equal(undone.state.version, 3);
  } finally {
    await harness.stop();
  }
});

test("relógio em contagem sobrevive a reinício (derivado de timestamps)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-restart-"));
  try {
    const dbPath = join(dir, "matchday.db");
    const outputDir = join(dir, "obs");
    const config = {
      configPath: join(dir, "config.json"),
      exeDir: dir,
      outputDir,
      files: {
        homeName: "Home Name.txt",
        homeScore: "Home Score.txt",
        awayName: "Away Name.txt",
        awayScore: "Away Score.txt",
        clock: "Clock.txt",
      },
      openBrowserOnStart: false,
      port: 0,
      bind: "127.0.0.1",
      accessPinHash: ACCESS_PIN_HASH,
      tokenSecret: SECRET,
      tokenTtlMs: 60_000,
    } as const;

    const first = MatchdayStore.open(dbPath).store;
    const writer = new TxtWriter(outputDir);
    const app = new MatchdayServer({ config, store: first, writer, localCheck: () => true });
    const server = app.start(0);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const token = await login(baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    await fetch(`${baseUrl}/api/setup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ homeTeam: "A", awayTeam: "B" }),
    });
    await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 1, action: { type: "SET_PERIOD", period: "FIRST_HALF" } }),
    });
    await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 2, action: { type: "START_CLOCK" } }),
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_500));
    await app.stop();
    first.close();

    const second = MatchdayStore.open(dbPath).store;
    const session = second.load();
    assert.equal(session.state?.clockRunning, true);
    assert.ok(session.state?.clockStartedAt);
    const startedAt = Date.parse(session.state.clockStartedAt!);
    const elapsed = Math.floor((Date.now() - startedAt) / 1000);
    assert.ok(elapsed >= 1);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("snapshot e Clock.txt usam o mesmo segundo autoritativo do servidor", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ homeTeam: "A", awayTeam: "B" }),
    });
    await fetch(`${harness.baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 1, action: { type: "SET_PERIOD", period: "SECOND_HALF" } }),
    });
    const clock = await fetch(`${harness.baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 2, action: { type: "START_CLOCK" } }),
    });
    const clockBody = await clock.json() as { state: { clockStartedAt: string } };
    const startedAt = Date.parse(clockBody.state.clockStartedAt);
    const expectedNow = startedAt + 1_250;
    harness.app.tickClock(expectedNow);
    assert.equal(readFileSync(join(harness.outputDir, "Clock.txt"), "utf8"), "45:01");
    const snapshot = harness.app.snapshot(expectedNow);
    assert.equal(snapshot.clockSeconds, 45 * 60 + 1);
    assert.equal(snapshot.clockMaxSeconds, 90 * 60);
    assert.equal(snapshot.serverNowMs, expectedNow);
  } finally {
    await harness.stop();
  }
});

test("tick do relógio mantém uma sequência contínua no Clock.txt", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ homeTeam: "A", awayTeam: "B" }),
    });
    await fetch(`${harness.baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 1, action: { type: "SET_PERIOD", period: "SECOND_HALF" } }),
    });
    const clock = await fetch(`${harness.baseUrl}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ baseVersion: 2, action: { type: "START_CLOCK" } }),
    });
    const clockBody = await clock.json() as { state: { clockStartedAt: string } };
    const startedAt = Date.parse(clockBody.state.clockStartedAt);

    for (const offsetMs of [0, 250, 999, 1_000, 1_250, 1_999, 2_000]) {
      const nowMs = startedAt + offsetMs;
      harness.app.tickClock(nowMs);
      const expected = `45:${String(Math.floor(offsetMs / 1_000)).padStart(2, "0")}`;
      assert.equal(readFileSync(join(harness.outputDir, "Clock.txt"), "utf8"), expected);
      assert.equal(harness.app.snapshot(nowMs).clockSeconds, 45 * 60 + Math.floor(offsetMs / 1_000));
    }
  } finally {
    await harness.stop();
  }
});

test("SSE emite evento de estado no arranque da stream", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const response = await fetch(`${harness.baseUrl}/api/stream?token=${encodeURIComponent(token)}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const { value } = await reader.read();
    const chunk = decoder.decode(value);
    assert.match(chunk, /event: state/);
    await reader.cancel();
  } finally {
    await harness.stop();
  }
});

test("SSE permanece ligado além do idle timeout durante uma partida parada", { timeout: 18_000 }, async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const response = await fetch(`${harness.baseUrl}/api/stream?token=${encodeURIComponent(token)}`);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read(); // snapshot inicial
    const startedAt = Date.now();
    for (let heartbeatIndex = 0; heartbeatIndex < 3; heartbeatIndex += 1) {
      const heartbeat = await Promise.race([
        reader.read(),
        Bun.sleep(6_500).then(() => { throw new Error("SSE heartbeat timed out."); }),
      ]);
      assert.equal(heartbeat.done, false);
      assert.match(decoder.decode(heartbeat.value), /event: heartbeat/);
    }
    assert.ok(Date.now() - startedAt >= 12_000, "a stream deve sobreviver muito além do idle timeout de 10s");
    await reader.cancel();
  } finally {
    await harness.stop();
  }
});

test("SSE remove o subscriber quando o cliente cancela a stream", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const response = await fetch(`${harness.baseUrl}/api/stream?token=${encodeURIComponent(token)}`);
    const reader = response.body!.getReader();
    await reader.read();
    const internals = harness.app as unknown as { subscribers: Set<unknown> };
    await reader.cancel();
    for (let i = 0; i < 20 && internals.subscribers.size > 0; i++) {
      await Bun.sleep(5);
    }
    assert.equal(internals.subscribers.size, 0);
  } finally {
    await harness.stop();
  }
});

test("entrega sw.js e responde a ping sem autenticação", async () => {
  const harness = await startApp({ local: true });
  try {
    const swRes = await fetch(`${harness.baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers.get("service-worker-allowed"), "/");
    assert.match(swRes.headers.get("content-type") || "", /javascript/);
    const swBody = await swRes.text();
    assert.ok(swBody.includes(`matchday-shell-v${APP_VERSION}`));
    assert.match(swBody, new RegExp(`const CACHE_NAME = "matchday-shell-v${APP_VERSION.replace(/\./g, "\\.")}-[0-9a-f]{16}";`));
    assert.ok(swBody.includes('const ASSETS = ["/"];'));
    assert.ok(swBody.includes('if (event.request.method !== "GET") return;'));
    assert.ok(swBody.includes("event.waitUntil("));

    const pingRes = await fetch(`${harness.baseUrl}/api/ping`);
    assert.equal(pingRes.status, 204);
  } finally {
    await harness.stop();
  }
});

test("OBS settings: clientes remotos não podem alterar host/backupHost/port/executablePath mas podem atualizar cenas e rótulos", async () => {
  const harness = await startApp({ local: false });
  try {
    const token = await login(harness.baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

    for (const payload of [
      { host: "192.168.1.99" },
      { backupHost: "192.168.1.100" },
      { port: 4456 },
      { executablePath: "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe" },
    ]) {
      const blocked = await fetch(`${harness.baseUrl}/api/obs/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify(payload),
      });
      assert.equal(blocked.status, 403);
    }

    const allowed = await fetch(`${harness.baseUrl}/api/obs/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        host: "127.0.0.1",
        backupHost: "",
        port: 4455,
        executablePath: "",
        scenes: { matchscore: "Scoreboard Main" },
        sceneLabels: { matchscore: "Main" },
      }),
    });
    assert.equal(allowed.status, 200);
    const body = await allowed.json() as { settings: { scenes: Record<string, string>; sceneLabels: Record<string, string> } };
    assert.equal(body.settings.scenes.matchscore, "Scoreboard Main");
    assert.equal(body.settings.sceneLabels.matchscore, "Main");
  } finally {
    await harness.stop();
  }
});

test("OBS settings: valida executablePath e host/backupHost e limpa password ao mudar destino", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

    for (const badPath of [
      "//attacker/share/obs64.exe",
      "/\\attacker/share/obs64.exe",
      "\\\\attacker\\share\\obs64.exe",
      "\\\\?\\C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe",
      "\\\\.\\C:\\obs64.exe",
      "C:\\Program Files\\..\\obs64.exe",
      "C:\\Windows\\System32\\cmd.exe",
      "obs64.exe",
    ]) {
      const res = await fetch(`${harness.baseUrl}/api/obs/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ executablePath: badPath }),
      });
      assert.equal(res.status, 400, `expected 400 for executablePath=${badPath}`);
    }

    const validPath = await fetch(`${harness.baseUrl}/api/obs/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ executablePath: "C:/Program Files/obs-studio/bin/64bit/obs64.exe" }),
    });
    assert.equal(validPath.status, 200);
    const validPathBody = await validPath.json() as { settings: { executablePath: string } };
    assert.equal(validPathBody.settings.executablePath, "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe");

    for (const badHost of [
      "127.0.0.1:4455",
      "ws://127.0.0.1",
      "127.0.0.1/path",
      "user@127.0.0.1",
      "127.0.0.1?q=1",
      "127.0.0.1#frag",
      "bad host",
      "999.999.999.999",
    ]) {
      const res = await fetch(`${harness.baseUrl}/api/obs/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ host: badHost }),
      });
      assert.equal(res.status, 400, `expected 400 for host=${badHost}`);

      const backupRes = await fetch(`${harness.baseUrl}/api/obs/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ backupHost: badHost }),
      });
      assert.equal(backupRes.status, 400, `expected 400 for backupHost=${badHost}`);
    }

    // Save initial host + password
    const initial = await fetch(`${harness.baseUrl}/api/obs/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ host: "obs-pc.local", backupHost: "::1", port: 4455, password: "secret" }),
    });
    assert.equal(initial.status, 200);
    assert.equal(((await initial.json()) as { settings: { passwordSet: boolean } }).settings.passwordSet, true);

    // Changing host without a new password clears the stored password
    const changedHost = await fetch(`${harness.baseUrl}/api/obs/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ host: "192.168.1.50", password: "" }),
    });
    assert.equal(changedHost.status, 200);
    assert.equal(((await changedHost.json()) as { settings: { passwordSet: boolean } }).settings.passwordSet, false);
    const persistedCleared = JSON.parse(readFileSync(join(harness.dir, "config.json"), "utf8")) as {
      obs: { password: string };
    };
    assert.equal(persistedCleared.obs.password, "");

    // Changing port WITH a new non-empty password saves the new password
    const changedPortWithPass = await fetch(`${harness.baseUrl}/api/obs/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ port: 4457, password: "new-secret" }),
    });
    assert.equal(changedPortWithPass.status, 200);
    assert.equal(((await changedPortWithPass.json()) as { settings: { passwordSet: boolean } }).settings.passwordSet, true);
    const persistedNew = JSON.parse(readFileSync(join(harness.dir, "config.json"), "utf8")) as {
      obs: { password: string };
    };
    assert.equal(persistedNew.obs.password, "new-secret");
  } finally {
    await harness.stop();
  }
});

test("rate limit impede bypass de lockout após resetAt, aplica backoff exponencial e limita tamanho do mapa", async () => {
  const harness = await startApp();
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    // 1 failure at T=0, then 4 more at T=59_000 -> lockout until T+119_000
    assert.equal((await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "000000" }),
    })).status, 401);

    now += 59_000;
    for (let i = 0; i < 4; i += 1) {
      assert.equal((await fetch(`${harness.baseUrl}/api/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "000000" }),
      })).status, 401);
    }

    // Past original resetAt (T+60_000), must STILL be locked (429)
    now += 2_000;
    assert.equal((await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: PIN }),
    })).status, 429);

    // Wait out 1st lockout (60s total from T+59_000 -> T+119_000)
    now += 58_001;
    // Trigger 2nd lockout with 5 more failures -> 2x backoff (120s)
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await fetch(`${harness.baseUrl}/api/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "000000" }),
      })).status, 401);
    }
    now += 61_000;
    assert.equal((await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: PIN }),
    })).status, 429);

    now += 60_000;
    assert.equal((await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: PIN }),
    })).status, 200);

    // Map size cap (<= 1000)
    const internals = harness.app as unknown as {
      authAttempts: Map<string, unknown>;
      setAuthAttempt: (key: string, attempt: unknown, nowMs: number) => void;
    };
    for (let i = 0; i < 1_050; i += 1) {
      internals.setAuthAttempt(`10.0.${Math.floor(i / 256)}.${i % 256}`, {
        count: 1,
        resetAt: now + 60_000,
        lockedUntil: 0,
        lockouts: 0,
        backoffUntil: 0,
      }, now);
    }
    assert.ok(internals.authAttempts.size <= 1_000);
  } finally {
    Date.now = originalNow;
    await harness.stop();
  }
});

test("CSP inclui hash SHA-256 do script inline e HTML suporta gzip e ETag 304", async () => {
  const harness = await startApp();
  try {
    const plainRes = await fetch(`${harness.baseUrl}/`, {
      headers: { "Accept-Encoding": "identity" },
    });
    assert.equal(plainRes.status, 200);
    const csp = plainRes.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /base-uri 'none'/);
    assert.match(csp, /form-action 'self'/);

    const etag = plainRes.headers.get("etag");
    assert.ok(etag && etag.startsWith(`W/"${APP_VERSION}-`));
    assert.equal(plainRes.headers.get("vary"), "Accept-Encoding");
    const htmlText = await plainRes.text();
    assert.ok(htmlText.includes("<!doctype html>") || htmlText.includes("<!DOCTYPE html>"));

    const notModified = await fetch(`${harness.baseUrl}/index.html`, {
      headers: { "If-None-Match": etag! },
    });
    assert.equal(notModified.status, 304);
    assert.equal(await notModified.text(), "");

    const gzipRes = await fetch(`${harness.baseUrl}/`, {
      headers: { "Accept-Encoding": "gzip, deflate" },
    });
    assert.equal(gzipRes.status, 200);
    assert.equal(gzipRes.headers.get("content-encoding"), "gzip");
    assert.equal(gzipRes.headers.get("etag"), etag);
  } finally {
    await harness.stop();
  }
});

test("rejeita Content-Type não-JSON, pedidos cross-site e isola SyntaxError interno", async () => {
  const harness = await startApp({ local: true });
  try {
    const badCt = await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ pin: PIN }),
    });
    assert.equal(badCt.status, 415);

    const missingCt = await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      body: JSON.stringify({ pin: PIN }),
    });
    assert.equal(missingCt.status, 415);

    const crossOrigin = await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ pin: PIN }),
    });
    assert.equal(crossOrigin.status, 403);

    const crossSite = await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ pin: PIN }),
    });
    assert.equal(crossSite.status, 403);

    const badJson = await fetch(`${harness.baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    assert.equal(badJson.status, 400);

    // Corrupt config.json on disk -> saveObsConfig throws SyntaxError -> must be 500, not 400
    const token = await login(harness.baseUrl);
    writeFileSync(join(harness.dir, "config.json"), "{corrupt-json", "utf8");
    const corruptConfigRes = await fetch(`${harness.baseUrl}/api/obs/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(corruptConfigRes.status, 500);
  } finally {
    await harness.stop();
  }
});

test("SSE limita número máximo de subscritores ativos", async () => {
  const harness = await startApp({ local: true });
  const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
  try {
    const token = await login(harness.baseUrl);
    for (let i = 0; i < 32; i += 1) {
      const res = await fetch(`${harness.baseUrl}/api/stream?token=${encodeURIComponent(token)}`);
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      await reader.read();
      readers.push(reader);
    }
    const overflow = await fetch(`${harness.baseUrl}/api/stream?token=${encodeURIComponent(token)}`);
    assert.equal(overflow.status, 503);
  } finally {
    for (const reader of readers) {
      await reader.cancel().catch(() => {});
    }
    await harness.stop();
  }
});

test("registo de jogadas (/api/plays) cria, edita nota, exporta TXT/CSV e limpa", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const setup = await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ homeTeam: "ACADÉMICA", awayTeam: "LOUROSA" }),
    });
    assert.equal(setup.status, 200);

    const created = await fetch(`${harness.baseUrl}/api/plays`, {
      method: "POST",
      headers,
      body: JSON.stringify({ type: "SAVE", side: "home", note: "GR" }),
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { play: { id: number; type: string; note: string }; plays: unknown[] };
    assert.equal(createdBody.play.type, "SAVE");
    assert.equal(createdBody.play.note, "GR");
    assert.equal(createdBody.plays.length, 1);

    const patched = await fetch(`${harness.baseUrl}/api/plays/${createdBody.play.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ note: "Grande defesa" }),
    });
    assert.equal(patched.status, 200);

    const txtRes = await fetch(`${harness.baseUrl}/api/plays/export?format=txt`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(txtRes.status, 200);
    const txt = await txtRes.text();
    assert.match(txt, /SAVE \| ACADÉMICA \| Grande defesa/);

    const csvRes = await fetch(`${harness.baseUrl}/api/plays/export?format=csv`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.match(csv, /^time,period,type,team,note,created_at/);
    assert.match(csv, /"SAVE","ACADÉMICA","Grande defesa"/);

    const cleared = await fetch(`${harness.baseUrl}/api/plays`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(cleared.status, 200);
    const listAfter = (await (
      await fetch(`${harness.baseUrl}/api/plays`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { plays: unknown[] };
    assert.equal(listAfter.plays.length, 0);
  } finally {
    await harness.stop();
  }
});

test("isLocalRequest rejeita pedidos 127.0.0.1 com cabeçalhos de proxy ou Tailscale Funnel", async () => {
  const fakeServer = { requestIP: () => ({ address: "127.0.0.1" }) } as unknown as Parameters<typeof isLocalRequest>[1];
  assert.equal(isLocalRequest(new Request("http://127.0.0.1/"), fakeServer), true);

  for (const header of [
    "x-forwarded-for",
    "forwarded",
    "x-forwarded-host",
    "tailscale-funnel-request",
    "cf-connecting-ip",
  ]) {
    assert.equal(
      isLocalRequest(new Request("http://127.0.0.1/", { headers: { [header]: "1.2.3.4" } }), fakeServer),
      false,
      `expected ${header} to be treated as remote`,
    );
  }

  const harness = await startApp({ useRealLocalCheck: true });
  try {
    const token = await login(harness.baseUrl);

    const proxied = await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "x-forwarded-for": "203.0.113.10",
      },
      body: JSON.stringify({ homeTeam: "ACADÉMICA", awayTeam: "BENFICA" }),
    });
    assert.equal(proxied.status, 403);

    const funneled = await fetch(`${harness.baseUrl}/api/setup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "tailscale-funnel-request": "1",
      },
      body: JSON.stringify({ homeTeam: "ACADÉMICA", awayTeam: "BENFICA" }),
    });
    assert.equal(funneled.status, 403);
  } finally {
    await harness.stop();
  }
});

test("GET /api/tailscale e POST /api/tailscale/funnel exigem autenticação e acesso local para alterar Funnel", async () => {
  let funnelActive = false;
  const mockStatus = (port: number): TailscaleStatus => ({
    available: true,
    running: true,
    dnsName: "matchday.tailnet.ts.net",
    tailnetUrl: `http://matchday.tailnet.ts.net:${port}`,
    funnelActive,
    funnelUrl: funnelActive ? "https://matchday.tailnet.ts.net" : null,
    error: null,
  });

  const remoteHarness = await startApp({
    useRealLocalCheck: true,
    getTailscaleStatus: async (port) => mockStatus(port),
    setTailscaleFunnel: async (port, enabled) => {
      funnelActive = enabled;
      return mockStatus(port);
    },
  });

  try {
    const unauthGet = await fetch(`${remoteHarness.baseUrl}/api/tailscale`);
    assert.equal(unauthGet.status, 401);

    const unauthPost = await fetch(`${remoteHarness.baseUrl}/api/tailscale/funnel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(unauthPost.status, 401);

    const token = await login(remoteHarness.baseUrl);
    const authGet = await fetch(`${remoteHarness.baseUrl}/api/tailscale`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(authGet.status, 200);
    const statusBody = (await authGet.json()) as TailscaleStatus;
    assert.equal(statusBody.available, true);
    assert.equal(statusBody.funnelActive, false);

    const proxiedPost = await fetch(`${remoteHarness.baseUrl}/api/tailscale/funnel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "x-forwarded-for": "198.51.100.2",
      },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(proxiedPost.status, 403);

    const localPost = await fetch(`${remoteHarness.baseUrl}/api/tailscale/funnel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(localPost.status, 200);
    const postBody = (await localPost.json()) as { tailscale: TailscaleStatus & { autoFunnel?: boolean } };
    assert.equal(postBody.tailscale.funnelActive, true);
    assert.equal(postBody.tailscale.funnelUrl, "https://matchday.tailnet.ts.net");
    assert.equal(postBody.tailscale.autoFunnel, true);
    const savedConfig = JSON.parse(readFileSync(join(remoteHarness.dir, "config.json"), "utf8")) as {
      tailscale?: { autoFunnel?: boolean };
    };
    assert.equal(savedConfig.tailscale?.autoFunnel, true);
  } finally {
    await remoteHarness.stop();
  }
});

test("POST /api/auth/local autentica localhost sem PIN e bloqueia pedidos remotos/proxy", async () => {
  const localHarness = await startApp({ local: true });
  try {
    const localRes = await fetch(`${localHarness.baseUrl}/api/auth/local`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(localRes.status, 200);
    const body = (await localRes.json()) as { token?: string; local?: boolean };
    assert.ok(body.token);
    assert.equal(body.local, true);

    const stateRes = await fetch(`${localHarness.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${body.token}` },
    });
    assert.equal(stateRes.status, 200);
  } finally {
    await localHarness.stop();
  }

  const remoteHarness = await startApp({ local: false });
  try {
    const remoteRes = await fetch(`${remoteHarness.baseUrl}/api/auth/local`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(remoteRes.status, 403);
  } finally {
    await remoteHarness.stop();
  }
});

test("GET /api/obs/scene-template devolve coleção de cenas OBS com as 5 fontes do marcador", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const res = await fetch(`${harness.baseUrl}/api/obs/scene-template`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const template = (await res.json()) as {
      name: string;
      scene_order: Array<{ name: string }>;
      sources: Array<{ name: string; id: string; settings?: { read_from_file?: boolean; file?: string } }>;
    };
    assert.equal(template.name, "Matchday Control");
    assert.ok(template.scene_order.length >= 1);
    const textSources = template.sources.filter((s) => s.id === "text_gdiplus_v3");
    assert.equal(textSources.length, 5);
    assert.ok(textSources.every((s) => s.settings?.read_from_file === true && Boolean(s.settings?.file)));
  } finally {
    await harness.stop();
  }
});

test("GET /api/diagnostics/export devolve diagnóstico com segredos removidos e health inclui connectedClients", async () => {
  const harness = await startApp({ local: true });
  try {
    const token = await login(harness.baseUrl);
    const diagRes = await fetch(`${harness.baseUrl}/api/diagnostics/export`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(diagRes.status, 200);
    const bundle = (await diagRes.json()) as {
      version: string;
      health: { connectedClients?: number };
      config: { accessPinHash: string; tokenSecret: string; obs?: { password?: string } } | null;
    };
    assert.ok(bundle.version);
    assert.equal(typeof bundle.health.connectedClients, "number");
    assert.equal(bundle.config?.accessPinHash, "[REDACTED]");
    assert.equal(bundle.config?.tokenSecret, "[REDACTED]");
  } finally {
    await harness.stop();
  }
});
