import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { randomTokenSecret } from "../src/auth";
import { loadConfig, normalizeObsConfig } from "../src/config";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "mc-config-"));
}

test("primeiro arranque grava outputDir relativo 'scoreboard' e resolve junto do exe", () => {
  const dir = tempDir();
  try {
    const configPath = join(dir, "config.json");
    const config = loadConfig({ configPath });
    assert.equal(config.outputDir, join(dir, "scoreboard"));
    const stored = JSON.parse(readFileSync(configPath, "utf8")) as {
      outputDir: string;
      accessPinHash: string;
      tokenSecret: string;
      openBrowserOnStart: boolean;
      obs: {
        enabled: boolean;
        host: string;
        backupHost?: string;
        port: number;
        scenes: { matchscore: string };
        previewProjector: { enabled: boolean; monitorIndex: number; autoOpen: boolean };
      };
    };
    assert.equal(stored.outputDir, "scoreboard");
    assert.equal("telescore" in stored, false);
    assert.equal(stored.openBrowserOnStart, true);
    assert.match(stored.accessPinHash, /^scrypt\$/);
    assert.equal(existsSync(join(dir, "pin.txt")), false);
    assert.equal(stored.obs.enabled, false);
    assert.equal(stored.obs.host, "127.0.0.1");
    assert.equal(stored.obs.backupHost, "");
    assert.equal(stored.obs.port, 4455);
    assert.equal(stored.obs.scenes.matchscore, "Match score");
    assert.deepEqual(stored.obs.previewProjector, { enabled: true, monitorIndex: 1, autoOpen: true });
    assert.ok(stored.tokenSecret.length >= 32);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outputDir relativo num config existente resolve contra a pasta do config", () => {
  const dir = tempDir();
  try {
    const configPath = join(dir, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        outputDir: "scoreboard",
        tokenSecret: randomTokenSecret(),
        pinHash: "legacy-pin-hash-ignored",
        telescore: { enabled: true, processName: "legacy.exe" },
      }),
    );
    const config = loadConfig({ configPath });
    assert.equal(config.outputDir, join(dir, "scoreboard"));
    const stored = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    assert.equal("telescore" in stored, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outputDir absoluto num config existente mantém-se", () => {
  const dir = tempDir();
  try {
    const configPath = join(dir, "config.json");
    const absolute = join(dir, "custom", "obs");
    writeFileSync(
      configPath,
      JSON.stringify({
        outputDir: absolute,
        tokenSecret: randomTokenSecret(),
        pinHash: "legacy-pin-hash-ignored",
      }),
    );
    const config = loadConfig({ configPath });
    assert.equal(config.outputDir, absolute);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("config existente sem tokenSecret recebe um segredo aleatório", () => {
  const dir = tempDir();
  try {
    const configPath = join(dir, "config.json");
    writeFileSync(configPath, JSON.stringify({ tokenSecret: "" }));
    const config = loadConfig({ configPath });
    assert.match(config.tokenSecret, /^[0-9a-f]{32,}$/i);
    const persisted = JSON.parse(readFileSync(configPath, "utf8")) as { tokenSecret: string };
    assert.equal(persisted.tokenSecret, config.tokenSecret);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tokenSecret não hexadecimal é rejeitado", () => {
  const dir = tempDir();
  try {
    const configPath = join(dir, "config.json");
    writeFileSync(configPath, JSON.stringify({ tokenSecret: "segredo previsível que não é hexadecimal" }));
    assert.throws(() => loadConfig({ configPath }), /hexadecimal characters/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cenas OBS personalizadas são normalizadas e preservam os defaults", () => {
  const config = normalizeObsConfig({
    scenes: {
      lineup: "Starting XI",
      music: "Opening music",
      invalid_key: "Também válido",
      "não-válida": "Ignorada",
    },
    sceneLabels: {
      lineup: "Apresentação das equipas",
    },
    previewProjector: {
      monitorIndex: 3,
      autoOpen: true,
    },
  });
  assert.equal(config.scenes.music, "Opening music");
  assert.equal(config.scenes.lineup, "Starting XI");
  assert.equal(config.scenes.invalid_key, "Também válido");
  assert.equal("não-válida" in config.scenes, false);
  assert.equal(config.sceneLabels?.lineup, "Apresentação das equipas");
  assert.deepEqual(config.previewProjector, { enabled: true, monitorIndex: 3, autoOpen: true });
  assert.equal(config.scenes.matchscore, "Match score");
  assert.equal(config.scenes.goal, "Goal alert");
  assert.equal(config.scenes.sponsors, "Sponsors");

  const configWithBackup = normalizeObsConfig({
    host: "192.168.1.100",
    backupHost: " 192.168.1.101 ",
  });
  assert.equal(configWithBackup.host, "192.168.1.100");
  assert.equal(configWithBackup.backupHost, "192.168.1.101");

  const configWithBackupIp = normalizeObsConfig({
    host: "192.168.1.100",
    backupIp: "192.168.1.102",
  });
  assert.equal(configWithBackupIp.backupHost, "192.168.1.102");
});

test("tokenTtlMs inválido ou abaixo do mínimo usa o valor por omissão", () => {
  const dir = tempDir();
  try {
    const configPath = join(dir, "config.json");
    for (const badTtl of [0, -1000, 59_999, "not-a-number", null]) {
      writeFileSync(
        configPath,
        JSON.stringify({
          tokenSecret: randomTokenSecret(),
          tokenTtlMs: badTtl,
        }),
      );
      const config = loadConfig({ configPath });
      assert.equal(config.tokenTtlMs, 12 * 60 * 60 * 1000);
    }

    writeFileSync(
      configPath,
      JSON.stringify({
        tokenSecret: randomTokenSecret(),
        tokenTtlMs: 300_000,
      }),
    );
    const valid = loadConfig({ configPath });
    assert.equal(valid.tokenTtlMs, 300_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("files.* rejeita traversal de caminhos e separadores de diretórios", () => {
  const dir = tempDir();
  try {
    const configPath = join(dir, "config.json");
    for (const badName of ["../escape.txt", "..\\escape.txt", "sub/Clock.txt", "sub\\Clock.txt", "C:Clock.txt", "..", ".", ""]) {
      writeFileSync(
        configPath,
        JSON.stringify({
          tokenSecret: randomTokenSecret(),
          files: {
            clock: badName,
          },
        }),
      );
      assert.throws(() => loadConfig({ configPath }), /Invalid filename for files\.clock/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
