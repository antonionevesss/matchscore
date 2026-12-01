import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  persistObsIfChanged,
  persistSnapshotIfChanged,
  shouldAcceptSnapshot,
} from "../src/ui/src/lib/api";
import {
  computeClockSeconds,
  formatClock,
  syncClockFromPayload,
  estimatedServerNowMs,
} from "../src/ui/src/lib/clock";
import { formatDateTime, getPeriodLabel, translate } from "../src/ui/src/lib/i18n";
import { safeParseJson, safeStorageGet, safeStorageRemove, safeStorageSet } from "../src/ui/src/lib/storage";
import type { ClockSyncState, MatchdayState, SnapshotPayload } from "../src/ui/src/lib/types";

const UI_HTML = readFileSync(join(import.meta.dir, "..", "src", "ui", "index.html"), "utf8");

function makeState(overrides: Partial<MatchdayState> = {}): MatchdayState {
  return {
    homeTeam: "ACADÉMICA",
    awayTeam: "VISITANTE",
    homeScore: 0,
    awayScore: 0,
    period: "FIRST_HALF",
    clockBaseSeconds: 0,
    clockRunning: false,
    clockStartedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

test("SSE sem RTT não arrasta um relógio já calibrado pela latência de rede", () => {
  let perfNow = 800;
  const nowFn = () => perfNow;
  let sync: ClockSyncState | null = null;

  // RTT de 800 ms: o midpoint (400 ms) corresponde a serverNowMs=10 400.
  sync = syncClockFromPayload(sync, { serverNowMs: 10_400 }, 0, 800, nowFn);
  assert.equal(estimatedServerNowMs(sync, nowFn), 10_800);
  const calibrated = { ...sync! };

  // Evento SSE sem RTT não deve recalibrar o offset.
  perfNow = 1_200;
  sync = syncClockFromPayload(sync, { serverNowMs: 10_800 }, null, null, nowFn);
  assert.deepEqual(sync, calibrated);
  assert.equal(estimatedServerNowMs(sync, nowFn), 11_200);

  // Resposta HTTP posterior com RTT conhecido continua a calibrar.
  perfNow = 1_400;
  sync = syncClockFromPayload(sync, { serverNowMs: 11_300 }, 1_200, 1_400, nowFn);
  assert.equal(estimatedServerNowMs(sync, nowFn), 11_400);
});

test("computeClockSeconds e formatClock calculam e limitam o relógio corretamente", () => {
  const snapshot: SnapshotPayload = {
    state: makeState({
      clockBaseSeconds: 60,
      clockRunning: true,
      clockStartedAt: "2026-01-01T00:00:00.000Z",
    }),
    clockMaxSeconds: 45 * 60,
  };
  const startedMs = Date.parse("2026-01-01T00:00:00.000Z");
  const sync: ClockSyncState = { serverNowMs: startedMs + 35_000, clientPerfMs: 100 };
  const secs = computeClockSeconds(snapshot, sync, startedMs, 100, () => 100);
  assert.equal(secs, 95);
  assert.equal(formatClock(secs), "01:35");
});

test("shouldAcceptSnapshot permite substituir cache antiga após reset ou 409", () => {
  const cachedState = makeState({ version: 12 });
  const freshLowerState = makeState({ version: 1 });

  // Sem cache e sem force, rejeita regressão de versão (SSE atrasado).
  assert.equal(shouldAcceptSnapshot(12, false, { state: freshLowerState }, false), false);

  // Com snapshotFromCache=true, primeira resposta do servidor substitui a cache.
  assert.equal(shouldAcceptSnapshot(12, true, { state: freshLowerState }, false), true);

  // Com force=true (HTTP /api/state ou 409 resync), substitui sempre.
  assert.equal(shouldAcceptSnapshot(12, false, { state: freshLowerState }, true), true);
  assert.equal(shouldAcceptSnapshot(12, false, { state: cachedState }, false), true);
});

test("persistSnapshotIfChanged e persistObsIfChanged evitam escritas redundantes", () => {
  const store = new Map<string, string>();
  let writes = 0;
  const original = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      writes += 1;
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  try {
    const snapV1: SnapshotPayload = { state: makeState({ version: 1 }) };
    const v1 = persistSnapshotIfChanged(snapV1, null, false);
    assert.equal(v1, 1);
    assert.equal(writes, 1);

    // Mesma versão não volta a escrever
    assert.equal(persistSnapshotIfChanged(snapV1, v1, false), 1);
    assert.equal(writes, 1);

    // Nova versão escreve
    const snapV2: SnapshotPayload = { state: makeState({ version: 2 }) };
    assert.equal(persistSnapshotIfChanged(snapV2, v1, false), 2);
    assert.equal(writes, 2);

    // OBS deduplicado
    const obs = { enabled: true, connected: true };
    const s1 = persistObsIfChanged(obs, null);
    assert.ok(s1);
    assert.equal(writes, 3);
    assert.equal(persistObsIfChanged(obs, s1), s1);
    assert.equal(writes, 3);
  } finally {
    if (original === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = original;
  }
});

test("safeStorage helpers não lançam exceção se localStorage falhar", () => {
  const original = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
    removeItem: () => { throw new Error("blocked"); },
  };
  try {
    assert.equal(safeStorageGet("k"), null);
    assert.equal(safeStorageSet("k", "v"), false);
    assert.equal(safeStorageRemove("k"), false);
    assert.equal(safeParseJson("{bad"), null);
  } finally {
    if (original === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = original;
  }
});

test("i18n traduz chaves e formata datas sem falhar", () => {
  assert.equal(translate("pt-PT", "clock.start"), "INICIAR");
  assert.equal(translate("en", "clock.start"), "START");
  assert.equal(getPeriodLabel("pt-PT", "FIRST_HALF"), "1.º TEMPO");
  assert.notEqual(formatDateTime("pt-PT", "2026-01-01T12:00:00.000Z"), "—");
});

test("HTML compilado usa fontes WOFF2, é compacto e respeita CSP sem handlers inline", () => {
  assert.ok(UI_HTML.includes("data:font/woff2;base64,"), "Deve embutir fontes WOFF2");
  assert.ok(!UI_HTML.includes("Poppins-Medium"), "Não deve incluir Poppins-Medium");
  assert.ok(!UI_HTML.includes("Poppins-SemiBold"), "Não deve incluir Poppins-SemiBold");
  assert.ok(UI_HTML.length < 600_000, `HTML compilado deve ser compacto (${UI_HTML.length} bytes)`);
  assert.ok(!/\son[a-z]+\s*=/i.test(UI_HTML), "Não deve conter handlers inline on*=");
  assert.ok(/<script\b[^>]*>[\s\S]+<\/script>/i.test(UI_HTML), "Deve conter script inline compilado");
});
