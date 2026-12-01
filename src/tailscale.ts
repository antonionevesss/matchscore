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
  const funnelUrl = urlMatch ? urlMatch[0].replace(/\/+$/, "") : (dnsName ? `https://${dnsName}` : null);
  return { funnelActive: true, funnelUrl };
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

  const tailnetUrl = dnsName ? `http://${dnsName}:${port}` : null;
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
