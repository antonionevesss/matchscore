import { existsSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { focusWindow, visibleWindowsForProcesses } from "./windows-window";

let kernel32Toolhelp: {
  CreateToolhelp32Snapshot: (flags: number, processId: number) => number | bigint | null;
  Process32FirstW: (snapshot: number | bigint, entryPtr: any) => boolean;
  Process32NextW: (snapshot: number | bigint, entryPtr: any) => boolean;
  CloseHandle: (handle: number | bigint) => boolean;
} | null = null;

if (process.platform === "win32") {
  try {
    const kernel32 = dlopen("kernel32.dll", {
      CreateToolhelp32Snapshot: {
        args: [FFIType.u32, FFIType.u32],
        returns: FFIType.ptr,
      },
      Process32FirstW: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.bool,
      },
      Process32NextW: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.bool,
      },
      CloseHandle: {
        args: [FFIType.ptr],
        returns: FFIType.bool,
      },
    });
    kernel32Toolhelp = kernel32.symbols as unknown as typeof kernel32Toolhelp;
  } catch {
    kernel32Toolhelp = null;
  }
}

export interface ObsLaunchResult {
  alreadyRunning: boolean;
  executablePath: string;
  processState?: ObsProcessState;
}

interface ObsSpawnOptions {
  cwd: string;
  detached: boolean;
  windowsHide: boolean;
}

export type ObsProcessState = "visible" | "hidden" | "notDetected" | "unknown";

export interface ObsLauncherDependencies {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  findOnPath?: () => string | null;
  isRunning?: () => boolean;
  processState?: () => ObsProcessState;
  spawn?: (path: string, options?: ObsSpawnOptions) => void;
}

const OBS_PROCESS_NAMES = ["obs64.exe", "obs.exe"];

export function validateConfiguredExecutablePath(path: string): void {
  const raw = String(path ?? "").trim();
  if (!raw || raw.includes("\0")) {
    throw new Error("The configured OBS executable must be an absolute local path to obs64.exe or obs.exe.");
  }
  if (
    raw.startsWith("\\\\") ||
    raw.startsWith("//") ||
    raw.startsWith("/\\") ||
    raw.startsWith("\\/") ||
    raw.startsWith("/") ||
    raw.startsWith("\\")
  ) {
    throw new Error("The OBS executable must be installed on a local drive; network paths are not allowed.");
  }

  const rawSegments = raw.split(/[/\\]+/);
  if (rawSegments.some((segment) => segment === "..")) {
    throw new Error("The configured OBS executable must be an absolute local path to obs64.exe or obs.exe.");
  }

  const normalized = win32.normalize(raw);
  if (
    normalized.startsWith("\\\\") ||
    normalized.startsWith("/") ||
    normalized.startsWith("\\\\?\\") ||
    normalized.startsWith("\\\\.\\")
  ) {
    throw new Error("The OBS executable must be installed on a local drive; network paths are not allowed.");
  }
  if (
    !/^[A-Za-z]:\\/.test(normalized) ||
    !win32.isAbsolute(normalized) ||
    !OBS_PROCESS_NAMES.includes(win32.basename(normalized).toLowerCase())
  ) {
    throw new Error("The configured OBS executable must be an absolute local path to obs64.exe or obs.exe.");
  }
}


/**
 * Starts OBS on Windows without creating a second instance when a visible OBS
 * window is already open. The executable can be configured, otherwise common OBS
 * Studio installation paths and PATH are checked.
 */
export function launchObs(
  configuredPath?: string,
  dependencies: ObsLauncherDependencies = {},
): ObsLaunchResult {
  const platform = dependencies.platform ?? process.platform;
  if (platform !== "win32") {
    throw new Error("OBS can only be started automatically on Windows.");
  }

  const path = configuredPath?.trim() ?? "";
  if (dependencies.isRunning) {
    if (dependencies.isRunning()) {
      return { alreadyRunning: true, executablePath: path || "obs64.exe" };
    }
  } else {
    const processState = dependencies.processState?.() ?? detectObsProcessState(platform);
    if (processState === "visible" || processState === "hidden") {
      return { alreadyRunning: true, executablePath: path || "obs64.exe", processState };
    }
  }

  const executablePath = findObsExecutable(path, dependencies);
  if (!executablePath) {
    throw new Error(
      "OBS executable not found. Install OBS Studio or set obs.executablePath in data/config.json.",
    );
  }

  (dependencies.spawn ?? spawnObs)(executablePath, {
    cwd: dirname(executablePath),
    detached: true,
    windowsHide: false,
  });
  return { alreadyRunning: false, executablePath };
}

function findObsExecutable(
  configuredPath: string,
  dependencies: ObsLauncherDependencies,
): string | null {
  const exists = dependencies.exists ?? existsSync;
  if (configuredPath) {
    validateConfiguredExecutablePath(configuredPath);
    const normalizedPath = win32.normalize(configuredPath);
    if (exists(normalizedPath)) return normalizedPath;
    throw new Error(`OBS executable not found at configured path: ${configuredPath}`);
  }

  const env = dependencies.env ?? process.env;
  const programFiles = env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const localAppData = env.LOCALAPPDATA || join(env.USERPROFILE || "", "AppData", "Local");
  const candidates = [
    join(programFiles, "obs-studio", "bin", "64bit", "obs64.exe"),
    join(programFilesX86, "obs-studio", "bin", "64bit", "obs64.exe"),
    join(localAppData, "Programs", "obs-studio", "bin", "64bit", "obs64.exe"),
  ];

  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }

  const fromPath = (dependencies.findOnPath ?? findObsOnPath)();
  return fromPath && exists(fromPath) ? fromPath : null;
}

function findObsOnPath(): string | null {
  const whereExe = join(process.env.SystemRoot || "C:\\Windows", "System32", "where.exe");
  for (const processName of OBS_PROCESS_NAMES) {
    try {
      const result = Bun.spawnSync([whereExe, processName], {
        stdout: "pipe",
        stderr: "ignore",
      });
      if (result.exitCode !== 0) continue;
      const firstPath = result.stdout.toString().split(/\r?\n/).map((line) => line.trim()).find(Boolean);
      if (firstPath) return firstPath;
    } catch {
      // PATH lookup is optional; fixed installation paths were checked first.
    }
  }
  return null;
}

export function detectObsProcessState(platform: NodeJS.Platform = process.platform): ObsProcessState {
  if (platform !== "win32") return "unknown";

  const processIds = detectObsProcessIds(platform);
  if (processIds === null) return "unknown";
  if (processIds.length === 0) return "notDetected";

  const windows = visibleWindowsForProcesses(new Set(processIds), platform);
  return windows?.length ? "visible" : "hidden";
}

export function detectObsProcessIds(platform: NodeJS.Platform = process.platform): number[] | null {
  if (platform !== "win32" || !kernel32Toolhelp) return null;

  const TH32CS_SNAPPROCESS = 0x00000002;
  let snapshot: number | bigint | null = null;
  try {
    snapshot = kernel32Toolhelp.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (isInvalidHandle(snapshot)) return null;

    const processIds: number[] = [];
    const entry = Buffer.alloc(568);
    entry.writeUInt32LE(568, 0);
    let hasNext = kernel32Toolhelp.Process32FirstW(snapshot, ptr(entry));
    while (hasNext) {
      const name = entry.toString("utf16le", 44, 564).replace(/\0.*$/, "").toLowerCase();
      if (OBS_PROCESS_NAMES.includes(name)) processIds.push(entry.readUInt32LE(8));
      hasNext = kernel32Toolhelp.Process32NextW(snapshot, ptr(entry));
    }
    return processIds;
  } catch {
    return null;
  } finally {
    if (!isInvalidHandle(snapshot)) {
      try {
        kernel32Toolhelp.CloseHandle(snapshot);
      } catch {
        // The failed probe is already represented by a null return value.
      }
    }
  }
}

function isInvalidHandle(handle: number | bigint | null): handle is null {
  return (
    handle === null ||
    handle === 0 ||
    handle === 0n ||
    handle === -1 ||
    handle === -1n ||
    handle === 0xffffffff ||
    handle === 0xffffffffffffffffn
  );
}

export function focusObsWindow(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return false;
  const processIds = detectObsProcessIds(platform);
  if (!processIds || processIds.length === 0) return false;

  const windows = visibleWindowsForProcesses(new Set(processIds), platform);
  if (!windows || windows.length === 0) return false;

  const target = windows.find((window) => window.title.trim().length > 0) ?? windows[0];
  return focusWindow(target.hwnd, platform);
}

function spawnObs(executablePath: string, options: ObsSpawnOptions): void {
  const child = Bun.spawn([executablePath], {
    cwd: options.cwd,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: options.detached,
    windowsHide: options.windowsHide,
  });
  (child as unknown as { unref?: () => void }).unref?.();
}
