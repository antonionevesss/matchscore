import { copyFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const outDir = join(root, "dist-ui");
const builtFile = join(outDir, "app.html");
const targetFile = join(root, "src", "ui", "index.html");

export function buildUi(): void {
  const viteCli = join(root, "node_modules", "vite", "bin", "vite.js");
  const result = Bun.spawnSync(["bun", viteCli, "build"], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) {
    throw new Error(`vite build failed with exit code ${result.exitCode ?? 1}`);
  }
  if (!existsSync(builtFile)) {
    throw new Error(`Expected single-file UI output at ${builtFile}`);
  }
  copyFileSync(builtFile, targetFile);
  rmSync(outDir, { recursive: true, force: true });
}

if (import.meta.main) {
  buildUi();
}
