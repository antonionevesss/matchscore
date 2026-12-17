import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { basename, dirname, join } from "node:path";
import { loadConfig } from "./config";
import { MatchdayStore } from "./store";
import { TxtWriter } from "./writer";
import { MatchdayServer, APP_VERSION } from "./api";
import { keepSystemAwake, type PowerRequest } from "./power";
import { configureDiagnostics, diagnosticError } from "./diagnostics";
import { isProcessAlive } from "./process";
import { getTailscaleStatus, setTailscaleFunnel } from "./tailscale";
import { startWindowsTray, type TrayHandle } from "./windows-tray";

const WATCHDOG_INTERVAL_MS = 5_000;
const WATCHDOG_MAX_LAG_MS = 2_000;
const SHUTDOWN_FORCE_EXIT_MS = 5_000;
// The writer only emits when the displayed second changes. A 25ms tick ensures
// the second change is written to Clock.txt and broadcast within ~12ms of the
// second boundary, eliminating phase drift and aliasing with OBS's 1.0s poll.
const CLOCK_TICK_MS = 25;
const CLOCK_IDLE_POLL_MS = 250;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

function windowsCmdPath(): string {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  return join(systemRoot, "System32", "cmd.exe");
}

let kernel32LockApi: ReturnType<typeof loadKernel32LockApi> | null | undefined;

function loadKernel32LockApi() {
  if (process.platform !== "win32") return null;
  try {
    return dlopen("kernel32.dll", {
      OpenProcess: {
        args: [FFIType.u32, FFIType.i32, FFIType.u32],
        returns: FFIType.ptr,
      },
      QueryFullProcessImageNameW: {
        args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      CloseHandle: {
        args: [FFIType.ptr],
        returns: FFIType.i32,
      },
    });
  } catch {
    return null;
  }
}

function queryWindowsProcessImageName(pid: number): string | null {
  if (process.platform !== "win32") return null;
  if (kernel32LockApi === undefined) kernel32LockApi = loadKernel32LockApi();
  if (!kernel32LockApi) return null;

  const handle = kernel32LockApi.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return null;
  try {
    const buffer = Buffer.alloc(1024 * 2);
    const size = new Uint32Array([1024]);
    const ok = kernel32LockApi.symbols.QueryFullProcessImageNameW(handle, 0, ptr(buffer), ptr(size));
    if (!ok || size[0] === 0) return null;
    return buffer.toString("utf16le", 0, size[0]! * 2);
  } catch {
    return null;
  } finally {
    try {
      kernel32LockApi.symbols.CloseHandle(handle);
    } catch {
      // ignore
    }
  }
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function hasArg(name: string): boolean {
  return process.argv.includes(name);
}

let fatalShutdown: ((code: number) => void) | null = null;
const startupLogPath = configureDiagnostics({
  configPath: argValue("--config"),
  logPath: argValue("--log"),
});

function reportFatal(kind: string, reason: unknown): void {
  console.error(`[fatal] ${kind}: ${diagnosticError(reason)}`);
  if (fatalShutdown) {
    fatalShutdown(1);
  } else {
    pauseInteractiveFailure();
    process.exit(1);
  }
}

// Registados antes de loadConfig/SQLite/Bun.serve: um erro de arranque deixa
// sempre uma explicação no log, mesmo quando o exe foi aberto por duplo clique.
process.on("uncaughtException", (error) => reportFatal("Uncaught exception", error));
process.on("unhandledRejection", (reason) => reportFatal("Unhandled rejection", reason));

function printHelp(): void {
  console.log(`Matchday Control v${APP_VERSION}

Usage:
  MatchdayControl.exe                   Start the server (creates config.json on first run)
  MatchdayControl.exe --config PATH     Use another configuration
  MatchdayControl.exe --log PATH        Write diagnostics to another log file
  MatchdayControl.exe --set-pin 123456  Set or update the operational PIN
  MatchdayControl.exe --print-pin       Show the initial PIN, if it still exists
  MatchdayControl.exe --help            Show this help

The initial PIN is generated randomly on first run. Save it and change it with
--set-pin after installing the application.`);
}

function isLockHolderAlive(pid: number, expectedExeName: string): boolean {
  if (!isProcessAlive(pid)) return false;
  if (process.platform === "win32" && expectedExeName) {
    const imagePath = queryWindowsProcessImageName(pid);
    if (imagePath && basename(imagePath).toLowerCase() !== expectedExeName.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function acquireLock(lockPath: string): boolean {
  const currentExeName = basename(process.execPath).toLowerCase();
  const lockPayload = `${process.pid}\n${currentExeName}\n`;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      writeFileSync(lockPath, lockPayload, { encoding: "utf8", flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
    }

    let staleContent: string;
    try {
      staleContent = readFileSync(lockPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return false;
    }

    const lines = staleContent.split(/\r?\n/);
    const pid = Number((lines[0] ?? "").trim());
    const recordedExeName = (lines[1] ?? "").trim().toLowerCase() || currentExeName;
    if (Number.isInteger(pid) && pid > 0 && isLockHolderAlive(pid, recordedExeName)) {
      return false;
    }

    try {
      if (readFileSync(lockPath, "utf8") !== staleContent) continue;
      unlinkSync(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return false;
    }
  }

  return false;
}

function releaseLock(lockPath: string): void {
  try {
    const firstLine = (readFileSync(lockPath, "utf8").split(/\r?\n/)[0] ?? "").trim();
    if (firstLine === String(process.pid)) unlinkSync(lockPath);
  } catch {
    // já removido
  }
}

function isTailscaleAddress(name: string, address: string): boolean {
  if (name.toLowerCase().includes("tailscale")) return true;
  const parts = address.split(".").map(Number);
  return parts.length === 4 && parts[0] === 100 && (parts[1] ?? 0) >= 64 && (parts[1] ?? 0) <= 127;
}

function logLanAddresses(port: number): void {
  console.log(`[server] Control available at http://localhost:${port} (local network: http://IP:${port})`);
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) {
        const isTailscale = isTailscaleAddress(name, address.address);
        const tag = isTailscale ? " (Tailscale / telemóvel)" : "";
        console.log(`[server]   ${name}: http://${address.address}:${port}${tag}`);
      }
    }
  }
}

function centerText(value: string, width: number): string {
  const text = value.slice(0, width);
  const left = Math.floor((width - text.length) / 2);
  return `${" ".repeat(left)}${text}${" ".repeat(width - left - text.length)}`;
}

function printPinBox(pin: string): void {
  const width = 52;
  const border = `+${"-".repeat(width)}+`;
  const useColor = process.stdout.isTTY === true;
  const cyan = useColor ? "\x1b[96m" : "";
  const yellow = useColor ? "\x1b[93m" : "";
  const bold = useColor ? "\x1b[1m" : "";
  const reset = useColor ? "\x1b[0m" : "";
  const line = (text = "") => `${cyan}|${centerText(text, width)}|${reset}`;
  const pinLeft = Math.floor((width - pin.length) / 2);
  const pinRight = width - pinLeft - pin.length;
  const pinLine = `${cyan}|${" ".repeat(pinLeft)}${yellow}${bold}${pin}${reset}${cyan}${" ".repeat(pinRight)}|${reset}`;

  const lines = [
    "",
    `${cyan}${border}${reset}`,
    line("MATCHDAY CONTROL"),
    line("INITIAL PIN - SAVE IT"),
    line(),
    pinLine,
    line(),
    line("OPEN THE PANEL IN YOUR BROWSER"),
    line("USE THIS PIN TO SIGN IN"),
    line("CHANGE IT LATER: --set-pin 123456"),
    `${cyan}${border}${reset}`,
    "",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function printInitialPin(configPath: string): void {
  const pinPath = join(dirname(configPath), "initial-pin.txt");
  if (!existsSync(pinPath)) return;
  const pin = readFileSync(pinPath, "utf8").trim();
  if (/^\d{6}$/.test(pin)) printPinBox(pin);
}

function openBrowser(url: string): void {
  try {
    const command =
      process.platform === "win32"
        ? [windowsCmdPath(), "/c", "start", "", url]
        : ["xdg-open", url];
    Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
    console.log(`[server] Opening the control panel in the browser: ${url}`);
  } catch (error) {
    console.warn(
      `[server] Could not open the browser: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Um duplo clique abre uma consola que desaparece quando o processo termina.
 * Aguarda apenas quando existe uma consola interativa; tarefas agendadas e
 * outros processos sem TTY continuam a terminar imediatamente para poderem
 * ser reiniciados pelo Windows.
 */
function pauseInteractiveFailure(): void {
  if (process.stdin.isTTY !== true && process.stdout.isTTY !== true) return;
  console.error(`[diagnostics] Press any key to close this window. Full details: ${startupLogPath}`);
  try {
    Bun.spawnSync([windowsCmdPath(), "/c", "pause"], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
  } catch {
    // The log already contains the error; pausing is only a convenience.
  }
}

function main(): void {
  console.log(`[diagnostics] Log file: ${startupLogPath}`);

  if (hasArg("--help") || hasArg("-h")) {
    printHelp();
    process.exit(0);
  }

  if (hasArg("--print-pin")) {
    const config = loadConfig({ configPath: argValue("--config") });
    const pinPath = join(dirname(config.configPath), "initial-pin.txt");
    if (existsSync(pinPath)) {
      printPinBox(readFileSync(pinPath, "utf8").trim());
    } else {
      console.log("PIN already set. To create a new one: --set-pin 123456");
    }
    process.exit(0);
  }

  const setPin = argValue("--set-pin");
  const config = loadConfig({ configPath: argValue("--config"), setPin: setPin ?? null });
  printInitialPin(config.configPath);
  const dataDir = dirname(config.configPath);

  const lockPath = join(dataDir, "matchday.lock");
  if (!acquireLock(lockPath)) {
    const panelUrl = `http://localhost:${config.port}`;
    console.error(
      `[server] Another Matchday Control instance is already running. The Windows service may already be active. Opening the panel at ${panelUrl}.`,
    );
    if (config.openBrowserOnStart) openBrowser(panelUrl);
    pauseInteractiveFailure();
    process.exit(1);
  }

  let store: MatchdayStore | null = null;
  let powerRequest: PowerRequest | null = null;
  let app: MatchdayServer;
  let writer: TxtWriter;
  let server: ReturnType<MatchdayServer["start"]>;
  let storeResult: ReturnType<typeof MatchdayStore.open>;
  let filesOk = true;

  try {
    storeResult = MatchdayStore.open(join(dataDir, "matchday.db"));
    store = storeResult.store;

    writer = new TxtWriter(config.outputDir, config.files);
    try {
      writer.probe();
    } catch (error) {
      filesOk = false;
      console.error(
        `[writer] Output directory is not writable (${config.outputDir}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const session = store.load();
    app = new MatchdayServer({ config, store, writer, initialSession: session });
    if (session.state) {
      writer.writeState(session.state, Date.now(), true);
      console.log(
        `[server] Estado restaurado · v${session.state.version} · ${session.state.homeTeam} ${session.state.homeScore}-${session.state.awayScore} ${session.state.awayTeam}`,
      );
    } else {
      console.log(`[server] No active match. Open http://localhost:${config.port} on the host computer to configure the teams.`);
    }

    server = app.start();
    powerRequest = keepSystemAwake();
    console.log("[power] Sleep, hibernation, and display shutdown disabled while the app is running.");
  } catch (error) {
    try {
      powerRequest?.release();
    } catch {
      // ignore cleanup errors on startup failure
    }
    try {
      store?.close();
    } catch {
      // ignore cleanup errors on startup failure
    }
    try {
      releaseLock(lockPath);
    } catch {
      // ignore cleanup errors on startup failure
    }
    throw error;
  }

  if (storeResult.restoredFromBackup) {
    console.warn(`[server] Estado restaurado a partir de backup. ${storeResult.startupError ?? ""}`);
  }
  if (!filesOk) {
    console.error(`[server] Starting in degraded mode: ${writer.lastError ?? "OBS output unavailable"}.`);
  }
  console.log(`[server] Matchday Control v${APP_VERSION} a correr em ${server.url.host} · Scoreboard: ${config.outputDir}`);
  const listenPort = server.port ?? config.port;
  logLanAddresses(listenPort);
  const tailscaleStartup = config.tailscale?.autoFunnel
    ? setTailscaleFunnel(listenPort, true)
    : getTailscaleStatus(listenPort);
  void tailscaleStartup
    .then((ts) => {
      if (ts.funnelActive && ts.funnelUrl) {
        console.log(`[server]   Funnel: ${ts.funnelUrl}`);
      } else if (config.tailscale?.autoFunnel && ts.error) {
        console.warn(`[server]   Auto-Funnel failed: ${ts.error}`);
      }
    })
    .catch(() => {
      // Tailscale status check is best-effort and must never block startup.
    });
  if (config.openBrowserOnStart) {
    openBrowser(`http://localhost:${listenPort}`);
  }

  let tray: TrayHandle | null = null;
  if (
    process.platform === "win32" &&
    process.stdout.isTTY === true &&
    !hasArg("--console") &&
    !hasArg("--no-tray") &&
    !process.env.MATCHDAY_NO_TRAY
  ) {
    tray = startWindowsTray({
      tooltip: `Matchday Control (:${listenPort})`,
      onOpenPanel: () => openBrowser(`http://localhost:${listenPort}`),
      onQuit: () => shutdown(0),
    });
  }

  // Relógio: corre a 25ms apenas quando o relógio está ativo; em pausa/inativo
  // reduz para 250ms e evita chamar tickClock sem trabalho pendente.
  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  let timersStopped = false;
  function scheduleClockTick(): void {
    if (timersStopped) return;
    const now = Date.now();
    const snapshot = app.snapshot(now);
    const isRunning = Boolean(snapshot.state?.clockRunning && snapshot.clockSeconds < snapshot.clockMaxSeconds);
    if (snapshot.state?.clockRunning || writer.hasPendingRetries) {
      app.tickClock(now);
    }
    clockTimer = setTimeout(scheduleClockTick, isRunning ? CLOCK_TICK_MS : CLOCK_IDLE_POLL_MS);
    clockTimer.unref?.();
  }
  scheduleClockTick();

  // Monitor de lag do event loop: regista aviso se houver latência anormal,
  // mas nunca encerra o processo por auto-sabotagem durante o jogo.
  let lastTick = Date.now();
  const watchdogTimer = setInterval(() => {
    const now = Date.now();
    const lag = now - lastTick - WATCHDOG_INTERVAL_MS;
    lastTick = now;
    if (lag > WATCHDOG_MAX_LAG_MS) {
      console.warn(`[watchdog] Event loop lag: ${lag}ms.`);
    }
  }, WATCHDOG_INTERVAL_MS);
  watchdogTimer.unref?.();

  let shuttingDown = false;
  function shutdown(code: number): void {
    if (shuttingDown) return;
    shuttingDown = true;
    timersStopped = true;
    if (clockTimer) {
      clearTimeout(clockTimer);
      clockTimer = null;
    }
    clearInterval(watchdogTimer);

    const forceExitTimer = setTimeout(() => {
      console.error("[server] Forced exit after shutdown timeout.");
      process.exit(code);
    }, SHUTDOWN_FORCE_EXIT_MS);
    forceExitTimer.unref?.();

    void app
      .stop()
      .catch((error) => {
        console.error(`[server] Error while stopping server: ${diagnosticError(error)}`);
      })
      .finally(() => {
        try {
          tray?.close();
        } catch {
          // ignore
        }
        try {
          powerRequest?.release();
        } catch (error) {
          console.warn(`[power] Error releasing power request: ${diagnosticError(error)}`);
        }
        try {
          store?.close();
        } catch (error) {
          console.warn(`[store] Error closing store: ${diagnosticError(error)}`);
        }
        try {
          releaseLock(lockPath);
        } catch (error) {
          console.warn(`[server] Error releasing lock: ${diagnosticError(error)}`);
        }
        clearTimeout(forceExitTimer);
        console.log("[server] Matchday Control stopped.");
        process.exit(code);
      });
  }

  fatalShutdown = shutdown;
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
}

try {
  main();
} catch (error) {
  reportFatal("Startup failure", error);
}
