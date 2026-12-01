import assert from "node:assert/strict";
import test from "node:test";
import { launchObs, validateConfiguredExecutablePath } from "../src/obs-launcher";

test("launcher do OBS não inicia outra instância quando já está aberto", () => {
  let spawned = false;
  const result = launchObs("", {
    platform: "win32",
    isRunning: () => true,
    spawn: () => { spawned = true; },
  });

  assert.deepEqual(result, { alreadyRunning: true, executablePath: "obs64.exe" });
  assert.equal(spawned, false);
});

test("launcher do OBS usa o caminho configurado", () => {
  let spawnedPath = "";
  let spawnedOptions: { cwd: string; detached: boolean; windowsHide: boolean } | undefined;
  const configuredPath = "C:\\OBS\\bin\\64bit\\obs64.exe";
  const result = launchObs(configuredPath, {
    platform: "win32",
    isRunning: () => false,
    exists: (path) => path === configuredPath,
    spawn: (path, options) => { spawnedPath = path; spawnedOptions = options; },
  });

  assert.deepEqual(result, { alreadyRunning: false, executablePath: configuredPath });
  assert.equal(spawnedPath, configuredPath);
  assert.deepEqual(spawnedOptions, {
    cwd: "C:\\OBS\\bin\\64bit",
    detached: true,
    windowsHide: false,
  });
});

test("launcher do OBS não duplica um processo escondido", () => {
  let spawned = false;
  const result = launchObs("C:\\OBS\\obs64.exe", {
    platform: "win32",
    processState: () => "hidden",
    exists: () => true,
    spawn: () => { spawned = true; },
  });

  assert.deepEqual(result, {
    alreadyRunning: true,
    executablePath: "C:\\OBS\\obs64.exe",
    processState: "hidden",
  });
  assert.equal(spawned, false);
});

test("launcher do OBS procura a instalação habitual quando não há caminho configurado", () => {
  let spawnedPath = "";
  const installedPath = "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe";
  const result = launchObs("", {
    platform: "win32",
    env: { ProgramFiles: "C:\\Program Files" },
    isRunning: () => false,
    exists: (path) => path === installedPath,
    spawn: (path) => { spawnedPath = path; },
  });

  assert.equal(result.alreadyRunning, false);
  assert.equal(result.executablePath, installedPath);
  assert.equal(spawnedPath, installedPath);
});

test("launcher do OBS explica quando o caminho configurado não existe", () => {
  assert.throws(
    () => launchObs("C:\\Missing\\obs64.exe", {
      platform: "win32",
      isRunning: () => false,
      exists: () => false,
    }),
    /OBS executable not found at configured path/,
  );
});

test("launcher do OBS rejeita executáveis arbitrários configurados remotamente", () => {
  assert.throws(
    () => launchObs("C:\\Windows\\System32\\calc.exe", {
      platform: "win32",
      isRunning: () => false,
      exists: () => true,
    }),
    /absolute local path to obs64\.exe or obs\.exe/,
  );
});

test("launcher do OBS rejeita executáveis numa partilha de rede", () => {
  assert.throws(
    () => launchObs("\\\\server\\share\\obs64.exe", {
      platform: "win32",
      isRunning: () => false,
      exists: () => true,
    }),
    /network paths are not allowed/,
  );
});

test("validateConfiguredExecutablePath rejeita UNC com barras inclinadas/mistas, prefixos de dispositivo e travessia", () => {
  const networkOrDevicePaths = [
    "//attacker/share/obs64.exe",
    "/\\attacker\\share\\obs64.exe",
    "\\/attacker/share/obs64.exe",
    "\\\\?\\C:\\OBS\\obs64.exe",
    "\\\\.\\C:\\OBS\\obs64.exe",
    "//?/C:/OBS/obs64.exe",
    "/OBS/obs64.exe",
  ];
  for (const badPath of networkOrDevicePaths) {
    assert.throws(
      () => validateConfiguredExecutablePath(badPath),
      /network paths are not allowed/,
      `expected rejection for ${badPath}`,
    );
  }

  const invalidLocalPaths = [
    "C:\\OBS\\..\\Other\\obs64.exe",
    "C:/OBS/../obs64.exe",
    "C:obs64.exe",
    "obs64.exe",
    "",
  ];
  for (const badPath of invalidLocalPaths) {
    assert.throws(
      () => validateConfiguredExecutablePath(badPath),
      /absolute local path to obs64\.exe or obs\.exe/,
      `expected rejection for ${badPath}`,
    );
  }

  assert.doesNotThrow(() => validateConfiguredExecutablePath("C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe"));
  assert.doesNotThrow(() => validateConfiguredExecutablePath("D:/OBS/obs.exe"));
});
