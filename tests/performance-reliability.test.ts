import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MatchdayServer } from "../src/api";
import { createInitialState } from "../src/domain/matchday";
import { isLocalObsHost, ObsWebSocketClient } from "../src/obs";
import { detectObsProcessState } from "../src/obs-launcher";
import { isProcessAlive } from "../src/process";
import { MatchdayStore } from "../src/store";
import { TxtWriter } from "../src/writer";

describe("performance e reliability", () => {
  test("isProcessAlive identifica processos ativos e inativos com ultra-baixa latência", () => {
    const start = performance.now();
    const selfAlive = isProcessAlive(process.pid);
    const fakeAlive = isProcessAlive(9999999);
    const elapsed = performance.now() - start;

    expect(selfAlive).toBe(true);
    expect(fakeAlive).toBe(false);
    // Verificação Win32 FFI deve demorar < 15ms
    expect(elapsed).toBeLessThan(15);
  });

  test("detectObsProcessState corre instantaneamente em memória", () => {
    const start = performance.now();
    const state = detectObsProcessState();
    const elapsed = performance.now() - start;

    expect(["visible", "hidden", "notDetected", "unknown"]).toContain(state);
    expect(elapsed).toBeLessThan(25);
  });

  test("isLocalObsHost identifica endereços locais e remotos corretamente", () => {
    expect(isLocalObsHost("localhost")).toBe(true);
    expect(isLocalObsHost("127.0.0.1")).toBe(true);
    expect(isLocalObsHost("::1")).toBe(true);
    expect(isLocalObsHost("192.168.1.96")).toBe(false);
    expect(isLocalObsHost("100.116.85.4")).toBe(false);
  });

  test("ObsWebSocketClient com host remoto não executa sondagens locais", async () => {
    let localProbeCalled = false;
    const client = new ObsWebSocketClient(
      {
        enabled: true,
        host: "192.168.1.96",
        port: 4455,
        password: "",
        scenes: { matchscore: "Score" },
      },
      {
        detectObsProcessStateAsync: async () => {
          localProbeCalled = true;
          return "visible";
        },
        detectPreviewProjectors: async () => {
          localProbeCalled = true;
          return 1;
        },
      }
    );

    const procStateAsync = await client.refreshProcessStateAsync();
    const projState = await client.refreshPreviewProjectorState();

    expect(localProbeCalled).toBe(false);
    expect(procStateAsync).toBe("unknown");
    expect(projState).toBe(null);
  });

  test("tickClock corre 1000 vezes em memória em poucos milissegundos", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matchday-perf-"));
    const { store } = MatchdayStore.open(join(dir, "matchday.db"));
    const writer = new TxtWriter(join(dir, "scoreboard"));
    const config = {
      configPath: join(dir, "config.json"),
      exeDir: dir,
      outputDir: join(dir, "scoreboard"),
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
      accessPinHash: "test",
      tokenSecret: "0123456789abcdef0123456789abcdef",
      tokenTtlMs: 60_000,
    };
    store.commit(createInitialState("HOME", "AWAY"), []);
    const server = new MatchdayServer({
      config,
      store,
      writer,
    });

    server.applyCommandAction({ type: "SET_PERIOD", period: "FIRST_HALF" });
    server.applyCommandAction({ type: "START_CLOCK" });

    const start = performance.now();
    let baseTime = Date.now();
    for (let i = 0; i < 1000; i++) {
      server.tickClock(baseTime + i * 100);
    }
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(500); // inclui 100 mudanças reais de segundo/Clock.txt

    await server.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("relógio nunca salta segundos com ticks de alta resolução (25ms)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matchday-clock-continuity-"));
    const { store } = MatchdayStore.open(join(dir, "matchday.db"));
    const writer = new TxtWriter(join(dir, "scoreboard"));
    const config = {
      configPath: join(dir, "config.json"),
      exeDir: dir,
      outputDir: join(dir, "scoreboard"),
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
      accessPinHash: "test",
      tokenSecret: "0123456789abcdef0123456789abcdef",
      tokenTtlMs: 60_000,
    };
    store.commit(createInitialState("HOME", "AWAY"), []);
    const server = new MatchdayServer({ config, store, writer });

    server.applyCommandAction({ type: "SET_PERIOD", period: "FIRST_HALF" });
    const startedSnapshot = server.applyCommandAction({ type: "START_CLOCK" });
    const startedAt = Date.parse(startedSnapshot.state!.clockStartedAt!);

    const observedClockValues: string[] = [];
    let lastSeen = "";

    // Simula 60 segundos com ticks a cada 25ms (2400 ticks)
    for (let offset = 0; offset <= 60_000; offset += 25) {
      const now = startedAt + offset;
      server.tickClock(now);
      const currentOnDisk = readFileSync(join(dir, "scoreboard", "Clock.txt"), "utf8");
      if (currentOnDisk !== lastSeen) {
        observedClockValues.push(currentOnDisk);
        lastSeen = currentOnDisk;
      }
    }

    // Deve conter rigorosamente todos os 61 segundos (00:00 até 01:00) consecutivos sem saltos
    expect(observedClockValues.length).toBe(61);
    for (let sec = 0; sec <= 60; sec++) {
      const min = Math.floor(sec / 60);
      const s = sec % 60;
      const expected = `${String(min).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
      expect(observedClockValues[sec]).toBe(expected);
    }

    await server.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
