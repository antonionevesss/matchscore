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
