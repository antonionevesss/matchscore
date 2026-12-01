import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const UI_SOURCE = readFileSync(join(import.meta.dir, "..", "src", "ui", "index.html"), "utf8");

function sourceBetween(startMarker: string, endMarker: string): string {
  const start = UI_SOURCE.indexOf(startMarker);
  const end = UI_SOURCE.indexOf(endMarker, start);
  assert.ok(start >= 0, `Missing start marker: ${startMarker}`);
  assert.ok(end > start, `Missing end marker: ${endMarker}`);
  return UI_SOURCE.slice(start, end);
}

test("SSE sem RTT não arrasta um relógio já calibrado pela latência de rede", () => {
  const source = sourceBetween(
    "function syncClockFromPayload",
    "function clockSeconds",
  );
  let performanceNow = 800;
  const ui: { clockSync: { serverNowMs: number; clientPerfMs: number } | null } = { clockSync: null };
  const factory = new Function(
    "ui",
    "clockPerfNow",
    `${source}; return { syncClockFromPayload, estimatedServerNowMs };`,
  ) as (
    uiState: typeof ui,
    clock: () => number,
  ) => {
    syncClockFromPayload: (payload: { serverNowMs: number }, start?: number, finish?: number) => void;
    estimatedServerNowMs: () => number;
  };
  const clock = factory(ui, () => performanceNow);

  // RTT de 800 ms: o midpoint (400 ms) corresponde a serverNowMs=10 400.
  clock.syncClockFromPayload({ serverNowMs: 10_400 }, 0, 800);
  assert.equal(clock.estimatedServerNowMs(), 10_800);
  const calibrated = { ...ui.clockSync! };

  // O evento foi enviado 400 ms antes de chegar. Não deve recalibrar o offset.
  performanceNow = 1_200;
  clock.syncClockFromPayload({ serverNowMs: 10_800 });
  assert.deepEqual(ui.clockSync, calibrated);
  assert.equal(clock.estimatedServerNowMs(), 11_200);

  // Uma resposta HTTP posterior, com RTT conhecido, continua a calibrar.
  performanceNow = 1_400;
  clock.syncClockFromPayload({ serverNowMs: 11_300 }, 1_200, 1_400);
  assert.equal(clock.estimatedServerNowMs(), 11_400);
});

test("um conflito entre dois painéis repete a ação rejeitada uma vez", async () => {
  const source = sourceBetween("async function drainCommands", "function setNotice");
  const action = { type: "SCORE", side: "home", delta: 1 };
  const ui = {
    draining: false,
    pendingActions: [action],
    token: "token",
    snapshot: { state: { version: 1 } },
    busy: true,
    teamDraft: null,
    overtimeEnabled: false,
  };
  let calls = 0;
  const api = async (_path: string, options: { body: string }) => {
    calls += 1;
    const request = JSON.parse(options.body) as { baseVersion: number };
    if (calls === 1) {
      assert.equal(request.baseVersion, 1);
      return { resynced: true, snapshot: { state: { version: 2 } } };
    }
    assert.equal(request.baseVersion, 2);
    return { state: { version: 3 } };
  };
  const acceptSnapshot = (snapshot: { state: { version: number } }) => { ui.snapshot = snapshot; };
  const factory = new Function(
    "ui",
    "api",
    "acceptSnapshot",
    "setNotice",
    "t",
    "render",
    "isConnectivityError",
    `${source}; return drainCommands;`,
  ) as (...args: unknown[]) => () => Promise<void>;
  const drainCommands = factory(
    ui,
    api,
    acceptSnapshot,
    () => {},
    (value: string) => value,
    () => {},
    () => false,
  );

  await drainCommands();
  assert.equal(calls, 2);
  assert.equal(ui.snapshot.state.version, 3);
  assert.equal(ui.pendingActions.length, 0);
  assert.equal(ui.draining, false);
  assert.equal(ui.busy, false);
});

test("erros de rede são normalizados e ativam o aviso offline traduzido", () => {
  const source = sourceBetween("async function apiFetch", "async function api(");
  assert.match(source, /networkError\.code = "NETWORK_ERROR"/);
  assert.match(source, /new Error\(t\("notice\.offline"\)\)/);
  assert.match(source, /markServerOffline\(\)/);
  assert.doesNotMatch(source, /throw err;/);
});

test("acceptSnapshot substitui cache localStorage obsoleto após reset de BD ou resync 409 e só persiste quando version muda", () => {
  const source = sourceBetween("function acceptSnapshot", "function send(");
  const writes: Array<{ key: string; value: string }> = [];
  const removals: string[] = [];
  const ui: Record<string, unknown> = {
    snapshot: { state: { version: 42, homeScore: 3, awayScore: 2, clockRunning: false } },
    snapshotFromCache: true,
    clockStartedAtMs: Number.NaN,
    lastPersistedSnapshotVersion: 42,
    lastStateAt: 0,
    lastSnapshotClientMs: 0,
    teamDraft: { home: "A", away: "B" },
  };
  let clockUpdates = 0;
  let timerSchedules = 0;

  const factory = new Function(
    "ui",
    "syncClockFromPayload",
    "parseClockStartedAtMs",
    "clockPerfNow",
    "safeStorageSet",
    "safeStorageRemove",
    "updateClockDisplay",
    "scheduleClockTick",
    `${source}; return acceptSnapshot;`,
  ) as (...args: unknown[]) => (
    payload: Record<string, unknown>,
    requestStartedAt?: unknown,
    requestFinishedAt?: unknown,
    options?: { force?: boolean },
  ) => boolean;

  const acceptSnapshot = factory(
    ui,
    () => {},
    (state: { clockStartedAt?: string } | null) => (state?.clockStartedAt ? Date.parse(state.clockStartedAt) : Number.NaN),
    () => 1234,
    (key: string, value: string) => {
      writes.push({ key, value });
      return true;
    },
    (key: string) => {
      removals.push(key);
      return true;
    },
    () => { clockUpdates += 1; },
    () => { timerSchedules += 1; },
  );

  // 1. Primeiro payload real do servidor (versão 1 após reset de BD) substitui o cache localStorage (versão 42).
  assert.equal(
    acceptSnapshot({ state: { version: 1, clockRunning: false }, clockSeconds: 0, clockMaxSeconds: 2700 }),
    true,
  );
  assert.equal((ui.snapshot as { state: { version: number } }).state.version, 1);
  assert.equal(ui.snapshotFromCache, false);
  assert.equal(writes.length, 1);
  assert.equal(ui.lastPersistedSnapshotVersion, 1);

  // 2. Tick de 1s com a mesma versão NÃO reescreve localStorage.
  assert.equal(
    acceptSnapshot({ state: { version: 1, clockRunning: true, clockStartedAt: "2026-01-01T00:00:00.000Z" }, clockSeconds: 1, clockMaxSeconds: 2700 }),
    true,
  );
  assert.equal(writes.length, 1);
  assert.equal(ui.clockStartedAtMs, Date.parse("2026-01-01T00:00:00.000Z"));

  // 3. Nova mutação (versão 5) persiste uma vez.
  assert.equal(
    acceptSnapshot({ state: { version: 5, clockRunning: false }, clockSeconds: 10, clockMaxSeconds: 2700 }),
    true,
  );
  assert.equal(writes.length, 2);
  assert.equal(ui.lastPersistedSnapshotVersion, 5);

  // 4. Evento SSE fora de ordem (versão 3 < 5, sem force e já sem snapshotFromCache) é ignorado.
  assert.equal(
    acceptSnapshot({ state: { version: 3, clockRunning: false }, clockSeconds: 5, clockMaxSeconds: 2700 }),
    false,
  );
  assert.equal((ui.snapshot as { state: { version: number } }).state.version, 5);

  // 5. Resposta autoritativa (/api/state, /api/setup ou 409 resync) com { force: true } substitui versão 5 por versão 2.
  assert.equal(
    acceptSnapshot({ state: { version: 2, clockRunning: false }, clockSeconds: 0, clockMaxSeconds: 2700 }, null, null, { force: true }),
    true,
  );
  assert.equal((ui.snapshot as { state: { version: number } }).state.version, 2);
  assert.equal(writes.length, 3);
  assert.equal(ui.lastPersistedSnapshotVersion, 2);

  // 6. Estado null limpa teamDraft e remove mc_last_snapshot.
  assert.equal(acceptSnapshot({ state: null }, { force: true }), true);
  assert.equal(ui.teamDraft, null);
  assert.deepEqual(removals, ["mc_last_snapshot"]);
  assert.ok(clockUpdates >= 5);
  assert.ok(timerSchedules >= 5);
});

test("safeStorage helpers protegem contra webviews restritas e não existem acessos diretos a localStorage fora dos helpers", () => {
  const helperSource = sourceBetween("function safeStorageGet", "function parseClockStartedAtMs");
  const throwingStorage = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("QuotaExceededError"); },
    removeItem() { throw new Error("SecurityError"); },
  };
  const factory = new Function(
    "localStorage",
    `${helperSource}; return { safeStorageGet, safeStorageSet, safeStorageRemove };`,
  ) as (storage: typeof throwingStorage) => {
    safeStorageGet: (key: string) => string | null;
    safeStorageSet: (key: string, value: string) => boolean;
    safeStorageRemove: (key: string) => boolean;
  };
  const helpers = factory(throwingStorage);
  assert.equal(helpers.safeStorageGet("mc_token"), null);
  assert.equal(helpers.safeStorageSet("mc_token", "abc"), false);
  assert.equal(helpers.safeStorageRemove("mc_token"), false);

  // Todos os acessos a localStorage devem estar encapsulados nos helpers.
  const withoutHelpers = UI_SOURCE.replace(helperSource, "");
  assert.doesNotMatch(withoutHelpers, /\blocalStorage\./);
});

test("persistObs só escreve mc_last_obs quando o valor serializado muda", () => {
  const source = sourceBetween("function persistObs", "const PLAYING =");
  let setCalls = 0;
  const ui = { lastPersistedObsJson: null as string | null };
  const factory = new Function(
    "ui",
    "safeStorageSet",
    `${source}; return persistObs;`,
  ) as (uiState: typeof ui, setFn: (k: string, v: string) => boolean) => (obs: unknown) => void;
  const persistObs = factory(ui, () => {
    setCalls += 1;
    return true;
  });

  persistObs({ enabled: true, connected: true });
  assert.equal(setCalls, 1);
  persistObs({ enabled: true, connected: true });
  assert.equal(setCalls, 1);
  persistObs({ enabled: true, connected: false });
  assert.equal(setCalls, 2);
});

test("refreshHealth lida com /api/health mínimo sem obs, respeita guarda in-flight e pausa quando oculto", async () => {
  const source = sourceBetween("async function refreshHealth", "let healthTimer = null;");
  let hidden = false;
  let apiCalls = 0;
  let resolveHealth: ((value: unknown) => void) | null = null;
  let persisted = 0;
  let renders = 0;
  const ui: Record<string, unknown> = {
    healthInFlight: false,
    health: null,
    obs: { enabled: true, connected: true },
    token: null,
    page: "game",
  };
  const factory = new Function(
    "ui",
    "document",
    "api",
    "markServerOnline",
    "persistObs",
    "loadLogs",
    "render",
    `${source}; return refreshHealth;`,
  ) as (...args: unknown[]) => (force?: boolean) => Promise<void>;

  const refreshHealth = factory(
    ui,
    { get hidden() { return hidden; } },
    () => {
      apiCalls += 1;
      return new Promise((resolve) => { resolveHealth = resolve; });
    },
    () => {},
    () => { persisted += 1; },
    async () => {},
    () => { renders += 1; },
  );

  // Quando oculto e sem force, não faz polling.
  hidden = true;
  await refreshHealth();
  assert.equal(apiCalls, 0);

  // Quando visível, guarda in-flight impede chamadas sobrepostas e resposta mínima sem obs preserva ui.obs.
  hidden = false;
  const first = refreshHealth();
  const second = refreshHealth();
  assert.equal(apiCalls, 1);
  resolveHealth!({ status: "ok" });
  await Promise.all([first, second]);
  assert.equal(ui.healthInFlight, false);
  assert.deepEqual(ui.health, { status: "ok" });
  assert.deepEqual(ui.obs, { enabled: true, connected: true });
  assert.equal(persisted, 0);
  assert.equal(renders, 1);
});

test("fontes embutidas excluem pesos não usados (Poppins Medium 500 e SemiBold 600) e scene-editor usa delegação", () => {
  const fontBlock = sourceBetween("/* __MATCHDAY_FONTS_START__ */", "/* __MATCHDAY_FONTS_END__ */");
  assert.doesNotMatch(fontBlock, /font-weight:500/);
  assert.doesNotMatch(fontBlock, /font-weight:600/);
  assert.match(fontBlock, /font-weight:400/);
  assert.match(fontBlock, /font-weight:700/);
  assert.doesNotMatch(UI_SOURCE, /bindSceneRemoveButtons/);
  assert.match(UI_SOURCE, /\$\("scene-editor"\)\?\.addEventListener\("click"/);

  // Garante que o script inline de src/ui/index.html compila sem erros de sintaxe.
  const scriptBody = sourceBetween("<script>", "</script>").slice("<script>".length);
  assert.doesNotThrow(() => new Function(scriptBody));
});
