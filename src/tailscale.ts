import { existsSync } from "node:fs";
import { join } from "node:path";

export interface TailscaleStatus {
  available: boolean;
  running: boolean;
  dnsName: string | null;
  tailnetUrl: string | null;
  funnelActive: boolean;
  funnelUrl: string | null;
  error: string | null;
}

export interface TailscaleCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface TailscaleDependencies {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  findOnPath?: () => string | null;
  runCommand?: (executable: string, args: string[], timeoutMs: number) => Promise<TailscaleCommandResult>;
}

const STATUS_TIMEOUT_MS = 2_000;
const UP_COMMAND_TIMEOUT_MS = 6_000;
const FUNNEL_COMMAND_TIMEOUT_MS = 8_000;

function defaultRunCommand(
  executable: string,
  args: string[],
  timeoutMs: number,
): Promise<TailscaleCommandResult> {
  return (async () => {
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const proc = Bun.spawn([executable, ...args], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      timer = setTimeout(() => {
        timedOut = true;
        try {
          proc.kill();
        } catch {
          // Process may have already exited.
        }
      }, timeoutMs);
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { exitCode, stdout, stderr, timedOut };
    } catch (error) {
      return {
        exitCode: -1,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        timedOut,
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  })();
}

function findTailscaleOnPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const whereExe = join(env.SystemRoot || "C:\\Windows", "System32", "where.exe");
  try {
    const result = Bun.spawnSync([whereExe, "tailscale.exe"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (result.exitCode !== 0) return null;
    const firstPath = result.stdout
      .toString()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return firstPath || null;
  } catch {
    return null;
  }
}

export function resolveTailscaleExecutable(dependencies: TailscaleDependencies = {}): string | null {
  const platform = dependencies.platform ?? process.platform;
  if (platform !== "win32") {
    return null;
  }

  const env = dependencies.env ?? process.env;
  const exists = dependencies.exists ?? existsSync;

  const candidates: string[] = [];
  const pushCandidate = (candidate: string | undefined) => {
    if (!candidate) return;
    const normalizedLower = candidate.toLowerCase();
    if (!candidates.some((item) => item.toLowerCase() === normalizedLower)) {
      candidates.push(candidate);
    }
  };

  if (env.ProgramFiles) {
    pushCandidate(join(env.ProgramFiles, "Tailscale", "tailscale.exe"));
  }
  pushCandidate("C:\\Program Files\\Tailscale\\tailscale.exe");

  if (env["ProgramFiles(x86)"]) {
    pushCandidate(join(env["ProgramFiles(x86)"], "Tailscale", "tailscale.exe"));
  }
  pushCandidate("C:\\Program Files (x86)\\Tailscale\\tailscale.exe");

  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }

  const fromPath = (dependencies.findOnPath ?? (() => findTailscaleOnPath(env)))();
  return fromPath && exists(fromPath) ? fromPath : null;
}

function unavailableStatus(error: string | null = null): TailscaleStatus {
  return {
    available: false,
    running: false,
    dnsName: null,
    tailnetUrl: null,
    funnelActive: false,
    funnelUrl: null,
    error,
  };
}

interface ParsedStatusJson {
  BackendState?: unknown;
  Self?: {
    DNSName?: unknown;
  } | null;
}

function normalizeHttpsRootUrl(rawUrl: string | null | undefined, fallbackDnsName: string | null = null): string | null {
  const candidate = rawUrl?.trim();
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.replace(/\.+$/, "");
      if (host) {
        return `https://${host}`;
      }
    } catch {
      const cleaned = candidate
        .replace(/^https?:\/\//i, "")
        .replace(/\/.*$/, "")
        .replace(/:443$/, "")
        .replace(/\.+$/, "");
      if (cleaned) {
        return `https://${cleaned}`;
      }
    }
  }
  const cleanDns = fallbackDnsName?.trim().replace(/\.+$/, "");
  return cleanDns ? `https://${cleanDns}` : null;
}

function parseFunnelStatus(
  output: string,
  port: number,
  dnsName: string | null,
): { funnelActive: boolean; funnelUrl: string | null } {
  if (!output.trim()) {
    return { funnelActive: false, funnelUrl: null };
  }
  const hasFunnelOn = /\(funnel on\)/i.test(output);
  if (!hasFunnelOn) {
    return { funnelActive: false, funnelUrl: null };
  }
  const portPattern = new RegExp(`(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}(?![0-9])`);
  if (!portPattern.test(output)) {
    return { funnelActive: false, funnelUrl: null };
  }
  const urlMatch = output.match(/https:\/\/[^\s)]+/i);
  const funnelUrl = normalizeHttpsRootUrl(urlMatch?.[0], dnsName);
  return { funnelActive: true, funnelUrl };
}

function parseStatusJson(stdout: string): ParsedStatusJson | null {
  if (!stdout.trim()) return null;
  try {
    return JSON.parse(stdout) as ParsedStatusJson;
  } catch {
    return null;
  }
}

function isNeedsLoginOutput(result: TailscaleCommandResult): boolean {
  const combined = `${result.stdout}\n${result.stderr}`;
  return /NeedsLogin|To authenticate, visit:|interactive login/i.test(combined);
}

export async function bringTailscaleUp(
  exe: string,
  dependencies: TailscaleDependencies = {},
): Promise<{ ok: boolean; error: string | null }> {
  const run = dependencies.runCommand ?? defaultRunCommand;
  const env = dependencies.env ?? process.env;
  const platform = dependencies.platform ?? process.platform;

  try {
    const initialStatus = await run(exe, ["status", "--json"], STATUS_TIMEOUT_MS);
    const initialParsed = parseStatusJson(initialStatus.stdout);
    const initialState = typeof initialParsed?.BackendState === "string" ? initialParsed.BackendState : "";

    if (initialState === "Running") {
      return { ok: true, error: null };
    }
    if (initialState === "NeedsLogin") {
      return { ok: false, error: "Tailscale requires interactive sign-in. Open Tailscale and log in first." };
    }

    let upResult = await run(exe, ["up", "--timeout=5s"], UP_COMMAND_TIMEOUT_MS);
    if ((upResult.exitCode !== 0 || upResult.timedOut) && platform === "win32") {
      const scExe = join(env.SystemRoot || "C:\\Windows", "System32", "sc.exe");
      await run(scExe, ["start", "Tailscale"], STATUS_TIMEOUT_MS);
      upResult = await run(exe, ["up", "--timeout=5s"], UP_COMMAND_TIMEOUT_MS);
    }

    if (isNeedsLoginOutput(upResult)) {
      return { ok: false, error: "Tailscale requires interactive sign-in. Open Tailscale and log in first." };
    }

    const afterStatus = await run(exe, ["status", "--json"], STATUS_TIMEOUT_MS);
    const afterParsed = parseStatusJson(afterStatus.stdout);
    const afterState = typeof afterParsed?.BackendState === "string" ? afterParsed.BackendState : "";

    if (afterState === "Running") {
      return { ok: true, error: null };
    }
    if (afterState === "NeedsLogin") {
      return { ok: false, error: "Tailscale requires interactive sign-in. Open Tailscale and log in first." };
    }
    if (upResult.exitCode === 0 && !upResult.timedOut && !afterParsed) {
      return { ok: true, error: null };
    }

    const errorMessage = upResult.timedOut
      ? "Timed out starting Tailscale."
      : upResult.stderr.trim() ||
        upResult.stdout.trim() ||
        afterStatus.stderr.trim() ||
        "Failed to start Tailscale.";
    return { ok: false, error: errorMessage };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getTailscaleStatus(
  port: number,
  dependencies: TailscaleDependencies = {},
): Promise<TailscaleStatus> {
  const executable = resolveTailscaleExecutable(dependencies);
  if (!executable) {
    return unavailableStatus(null);
  }

  const run = dependencies.runCommand ?? defaultRunCommand;
  const statusResult = await run(executable, ["status", "--json"], STATUS_TIMEOUT_MS);

  if (statusResult.timedOut) {
    return {
      available: true,
      running: false,
      dnsName: null,
      tailnetUrl: null,
      funnelActive: false,
      funnelUrl: null,
      error: "Timed out checking Tailscale status.",
    };
  }

  let parsed: ParsedStatusJson | null = null;
  if (statusResult.stdout.trim()) {
    try {
      parsed = JSON.parse(statusResult.stdout) as ParsedStatusJson;
    } catch {
      parsed = null;
    }
  }

  if (!parsed) {
    const errorMessage =
      statusResult.stderr.trim() ||
      statusResult.stdout.trim() ||
      "Unable to read Tailscale status.";
    return {
      available: true,
      running: false,
      dnsName: null,
      tailnetUrl: null,
      funnelActive: false,
      funnelUrl: null,
      error: errorMessage,
    };
  }

  const backendState = typeof parsed.BackendState === "string" ? parsed.BackendState : "";
  const running = backendState === "Running";
  const rawDnsName = typeof parsed.Self?.DNSName === "string" ? parsed.Self.DNSName.trim() : "";
  const dnsName = rawDnsName ? rawDnsName.replace(/\.+$/, "") : null;

  if (!running) {
    const stateError =
      backendState === "NeedsLogin"
        ? "Tailscale requires sign-in."
        : backendState === "Stopped"
          ? "Tailscale is stopped."
          : statusResult.stderr.trim() || null;
    return {
      available: true,
      running: false,
      dnsName,
      tailnetUrl: null,
      funnelActive: false,
      funnelUrl: null,
      error: stateError,
    };
  }

  const tailnetUrl = normalizeHttpsRootUrl(null, dnsName);
  const funnelResult = await run(executable, ["funnel", "status"], STATUS_TIMEOUT_MS);
  if (funnelResult.timedOut) {
    return {
      available: true,
      running: true,
      dnsName,
      tailnetUrl,
      funnelActive: false,
      funnelUrl: null,
      error: "Timed out checking Tailscale Funnel status.",
    };
  }

  const { funnelActive, funnelUrl } =
    funnelResult.exitCode === 0
      ? parseFunnelStatus(funnelResult.stdout, port, dnsName)
      : { funnelActive: false, funnelUrl: null };

  return {
    available: true,
    running: true,
    dnsName,
    tailnetUrl,
    funnelActive,
    funnelUrl,
    error: null,
  };
}

export async function setTailscaleFunnel(
  port: number,
  enabled: boolean,
  dependencies: TailscaleDependencies = {},
): Promise<TailscaleStatus> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return unavailableStatus("Invalid server port.");
  }

  const executable = resolveTailscaleExecutable(dependencies);
  if (!executable) {
    return unavailableStatus("Tailscale is not installed on this computer.");
  }

  const run = dependencies.runCommand ?? defaultRunCommand;
  if (enabled) {
    const upResult = await bringTailscaleUp(executable, dependencies);
    if (!upResult.ok) {
      const status = await getTailscaleStatus(port, dependencies);
      return {
        ...status,
        error: upResult.error ?? status.error,
      };
    }
  }

  const args = enabled ? ["funnel", "--bg", String(port)] : ["funnel", "--https=443", "off"];
  const result = await run(executable, args, FUNNEL_COMMAND_TIMEOUT_MS);

  const status = await getTailscaleStatus(port, dependencies);
  if (result.timedOut) {
    return {
      ...status,
      error: "Timed out configuring Tailscale Funnel.",
    };
  }
  if (result.exitCode !== 0) {
    const commandError =
      result.stderr.trim() ||
      result.stdout.trim() ||
      "Failed to configure Tailscale Funnel.";
    return {
      ...status,
      error: commandError,
    };
  }

  return status;
}
