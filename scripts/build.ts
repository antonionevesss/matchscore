import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildUi } from "./build-ui.ts";
import { isProcessAlive } from "../src/process";
import packageMetadata from "../package.json" with { type: "json" };

const root = resolve(import.meta.dir, "..");
const windowsVersion = `${packageMetadata.version.match(/^\d+\.\d+\.\d+/)?.[0] ?? "0.0.0"}.0`;
const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });
const dataDir = join(dist, "data");
mkdirSync(dataDir, { recursive: true });
const scoreboardDir = join(dist, "scoreboard");
mkdirSync(scoreboardDir, { recursive: true });
function migrateRuntimeFile(name: string): void {
  const source = join(dist, name);
  const target = join(dataDir, name);
  if (!existsSync(source) || existsSync(target)) return;
  try {
    renameSync(source, target);
    console.log(`[build] migrated: ${name} → data/${name}`);
  } catch (error) {
    console.warn(`[build] could not migrate ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

for (const file of ["config.json", "matchday.db", "matchday.db-shm", "matchday.db-wal", "matchday.db.bak", "matchday.db.bak2"]) {
  migrateRuntimeFile(file);
}

function removeStaleLock(lockPath: string): void {
  if (!existsSync(lockPath)) return;
  try {
    const pid = Number(readFileSync(lockPath, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) return;
    unlinkSync(lockPath);
    console.log(`[build] removed stale lock: ${lockPath}`);
  } catch {
    // Se não for possível confirmar que é antigo, preserva-se por segurança.
  }
}

removeStaleLock(join(dist, "matchday.lock"));
removeStaleLock(join(dataDir, "matchday.lock"));

// Artefactos de versões antigas do pacote; não são necessários para executar a app.
for (const file of ["config.example.json", "task.template.xml", "matchday-task.xml"]) {
  const stalePath = join(dist, file);
  if (existsSync(stalePath)) unlinkSync(stalePath);
}
const staleScoreboardReadme = join(scoreboardDir, "README.txt");
if (existsSync(staleScoreboardReadme)) unlinkSync(staleScoreboardReadme);

const migratedConfig = join(dataDir, "config.json");
if (existsSync(migratedConfig)) {
  try {
    const payload = JSON.parse(readFileSync(migratedConfig, "utf8")) as Record<string, unknown>;
    if (payload.outputDir === "scoreboard") {
      payload.outputDir = "../scoreboard";
      writeFileSync(migratedConfig, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      console.log("[build] updated outputDir for the data/scoreboard layout.");
    }
  } catch (error) {
    console.warn(`[build] could not update data/config.json: ${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log("[build] compiling MatchdayControl.exe…");
buildUi();
const result = Bun.spawnSync(
  [
    "bun",
    "build",
    "--compile",
    join(root, "src", "server.ts"),
    "--outfile",
    join(dist, "MatchdayControl.exe"),
    "--minify",
    "--loader",
    ".html:text",
    "--windows-title=Matchday Control",
    "--windows-publisher=Matchday Control contributors",
    "--windows-description=Scoreboard control and OBS scenes",
    `--windows-version=${windowsVersion}`,
    "--windows-copyright=Matchday Control contributors",
    `--windows-icon=${join(root, "assets", "matchday.ico")}`,
  ],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
);
if (result.exitCode !== 0) {
  console.error("[build] falhou.");
  process.exit(result.exitCode ?? 1);
}

for (const file of ["install-service.cmd", "uninstall-service.cmd"]) {
  copyFileSync(join(root, file), join(dist, file));
}
copyFileSync(join(root, "CHANGELOG.md"), join(dist, "CHANGELOG.md"));

console.log("[build] complete:");
console.log(`  ${join(dist, "MatchdayControl.exe")}`);
console.log(`  ${join(dist, "scoreboard")} (.txt output files)`);
console.log(`  ${join(dist, "data")} (configuration and internal data)`);
console.log(`  ${join(dist, "install-service.cmd")}`);
console.log(`  ${join(dist, "uninstall-service.cmd")}`);
console.log(`  ${join(dist, "CHANGELOG.md")}`);
