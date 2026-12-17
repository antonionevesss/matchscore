import type { Server } from "bun";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join, win32 } from "node:path";
import { createInitialState, currentClockSeconds, MATCHDAY_PERIOD_MAX_SECONDS, normalizeTeamName, type MatchdayState } from "./domain/matchday";
import { formatPlayClock, isMatchPlaySide, isMatchPlayType, normalizePlayNote, type MatchPlay } from "./domain/plays";
import { applyCommand, isMatchdayCommandAction, type MatchdayCommandAction } from "./commands";
import { verifyAccessPasswordAsync, verifyToken, signToken, type TokenVerification } from "./auth";
import { MatchdayStore, ConflictError } from "./store";
import { TxtWriter } from "./writer";
import { DEFAULT_OBS_CONFIG, isValidObsSceneKey, normalizeObsConfig, saveObsConfig, saveTailscaleConfig, type AppConfig, type ObsConfig } from "./config";
import { ObsWebSocketClient, type ObsSceneKey } from "./obs";
import { buildObsSceneCollectionTemplate, buildObsScoreboardFiles, enableObsWebSocketConfig, inspectObsWebSocketConfig } from "./obs-setup";
import { focusObsWindow, launchObs as launchObsProcess, type ObsLaunchResult } from "./obs-launcher";
import { getTailscaleStatus, setTailscaleFunnel, type TailscaleStatus } from "./tailscale";
import { isLogCategory, isLogLevel, PersistentLogStore, type AppLogEvent, type LogQuery } from "./log";
import embeddedUi from "./ui/index.html";
import packageMetadata from "../package.json" with { type: "json" };

export const APP_VERSION = packageMetadata.version;

type BunServer = Server<undefined>;

/**
 * Em modo compilado, o HTML vem embutido no exe (loader ".html" → "text").
 * Em dev/testes o import resolve como indefinido; lê-se do source tree.
 */
function loadUiHtml(): string {
  const embedded = embeddedUi as unknown;
  if (typeof embedded === "string" && embedded.length > 0) return embedded;
  return readFileSync(join(import.meta.dir, "ui", "index.html"), "utf8");
}

function computeInlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptPattern.exec(html)) !== null) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    if (/\bsrc\s*=/i.test(attrs) || body.length === 0) continue;
    const digest = createHash("sha256").update(body, "utf8").digest("base64");
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes;
}

const UI_HTML = loadUiHtml();
const UI_HTML_BYTES = new TextEncoder().encode(UI_HTML);
const UI_HTML_GZIP = Bun.gzipSync(UI_HTML_BYTES);
const UI_HTML_HASH = createHash("sha256").update(UI_HTML_BYTES).digest("hex").slice(0, 16);
const UI_HTML_ETAG = `W/"${APP_VERSION}-${UI_HTML_HASH}"`;
const INLINE_SCRIPT_HASHES = computeInlineScriptHashes(UI_HTML);
const SCRIPT_SRC_DIRECTIVE = INLINE_SCRIPT_HASHES.length > 0 ? INLINE_SCRIPT_HASHES.join(" ") : "'none'";
const CONTENT_SECURITY_POLICY =
  `default-src 'self'; script-src ${SCRIPT_SRC_DIRECTIVE}; style-src 'unsafe-inline'; font-src data: 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;

const SW_SCRIPT = `
const CACHE_NAME = "matchday-shell-v${APP_VERSION}-${UI_HTML_HASH}";
const ASSETS = ["/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate" || url.pathname === "/" || url.pathname === "/index.html") {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {})
            );
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(event.request);
          if (cached) return cached;
          const rootCached = await caches.match("/");
          if (rootCached) return rootCached;
          return new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
        })
    );
  }
});
`.trim();

const SECURITY_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
} as const;

interface MatchdaySnapshot {
  state: MatchdayState | null;
  undoAvailable: boolean;
  /** Valor autoritativo usado pelo Clock.txt e enviado a todos os painéis. */
  clockSeconds: number;
  /** Instante do servidor usado como referência para sincronizar os painéis. */
  serverNowMs: number;
  /** Limite autoritativo do período atual, partilhado com todos os painéis. */
  clockMaxSeconds: number;
}

interface HealthReport {
  checkedAt: string;
  status: "ok" | "degraded";
  uptime: number;
  stateVersion: number | null;
  filesOk: boolean;
  lastError: string | null;
  lastWriteAt: string | null;
  obs: ReturnType<ObsWebSocketClient["status"]>;
  version: string;
  port: number;
  serverNowMs: number;
  connectedClients?: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

// Keep the stream visibly active well inside Bun's default HTTP idle timeout.
// The route also disables that timeout, but a frequent application heartbeat
// lets the browser watchdog distinguish a healthy quiet match from a dead link.
const SSE_HEARTBEAT_MS = 5_000;
const SSE_HIGH_WATER_MARK = 16;
const MAX_SSE_SUBSCRIBERS = 32;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const MAX_AUTH_ATTEMPTS = 5;
const AUTH_WINDOW_MS = 60_000;
const AUTH_LOCK_MS = 60_000;
const MAX_AUTH_LOCK_MS = 15 * 60_000;
const MAX_AUTH_ATTEMPTS_ENTRIES = 1_000;
const SSE_ENCODER = new TextEncoder();
interface AuthAttempt {
  count: number;
  resetAt: number;
  lockedUntil: number;
  lockouts: number;
  backoffUntil: number;
}

export class MatchdayServer {
  private readonly store: MatchdayStore;
  private readonly writer: TxtWriter;
  private readonly config: AppConfig;
  private readonly obs: ObsWebSocketClient;
  private readonly launchObsProcess: (configuredPath?: string) => ObsLaunchResult;
  private readonly focusObsProcess: () => boolean;
  private readonly fetchTailscaleStatus: (port: number) => Promise<TailscaleStatus>;
  private readonly configureTailscaleFunnel: (port: number, enabled: boolean) => Promise<TailscaleStatus>;
  private readonly localCheck: (request: Request, server: BunServer) => boolean;
  private readonly subscribers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private readonly authAttempts = new Map<string, AuthAttempt>();
  private readonly logStore: PersistentLogStore;
  private currentSession: { state: MatchdayState | null; history: MatchdayState[] } = { state: null, history: [] };
  private lastTickClockSeconds: number | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private authCleanupTimer: ReturnType<typeof setInterval> | null = null;
  private server: BunServer | null = null;

  constructor(options: {
    config: AppConfig;
    store: MatchdayStore;
    writer: TxtWriter;
    initialSession?: { state: MatchdayState | null; history: MatchdayState[] };
    localCheck?: (request: Request, server: BunServer) => boolean;
    launchObsProcess?: (configuredPath?: string) => ObsLaunchResult;
    focusObsProcess?: () => boolean;
    getTailscaleStatus?: (port: number) => Promise<TailscaleStatus>;
    setTailscaleFunnel?: (port: number, enabled: boolean) => Promise<TailscaleStatus>;
  }) {
    this.config = options.config;
    this.store = options.store;
    this.writer = options.writer;
    this.currentSession = options.initialSession ?? this.store.load();
    this.lastTickClockSeconds = this.currentSession.state ? currentClockSeconds(this.currentSession.state) : null;
    this.obs = new ObsWebSocketClient(options.config.obs, {
      onLog: (event) => this.addLog(event),
    });
    this.logStore = new PersistentLogStore(join(options.config.exeDir, "events.jsonl"));
    this.launchObsProcess = options.launchObsProcess ?? launchObsProcess;
    this.focusObsProcess = options.focusObsProcess ?? focusObsWindow;
    this.fetchTailscaleStatus = options.getTailscaleStatus ?? getTailscaleStatus;
    this.configureTailscaleFunnel = options.setTailscaleFunnel ?? setTailscaleFunnel;
    this.localCheck = options.localCheck ?? isLocalRequest;
    this.addLog({ category: "system", level: "info", message: "Control initialized." });
  }

  start(portOverride?: number): BunServer {
    this.server = Bun.serve({
      port: portOverride ?? this.config.port,
      hostname: this.config.bind,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      fetch: (request, server) => this.handle(request, server),
    });
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), SSE_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
    this.authCleanupTimer = setInterval(() => this.cleanupAuthAttempts(), AUTH_WINDOW_MS);
    this.authCleanupTimer.unref?.();
    this.obs.start();
    this.addLog({ category: "system", level: "success", message: `Server listening on ${this.config.bind}:${this.port}.` });
    return this.server;
  }

  get port(): number {
    return this.server?.port ?? this.config.port;
  }

  snapshot(nowMs = Date.now()): MatchdaySnapshot {
    return this.snapshotFromSession(this.currentSession, nowMs);
  }

  private snapshotFromSession(session: { state: MatchdayState | null; history: MatchdayState[] }, nowMs: number): MatchdaySnapshot {
    return {
      state: session.state,
      undoAvailable: session.history.length > 0,
      clockSeconds: session.state ? currentClockSeconds(session.state, nowMs) : 0,
      serverNowMs: nowMs,
      clockMaxSeconds: session.state ? MATCHDAY_PERIOD_MAX_SECONDS[session.state.period] : 0,
    };
  }

  /**
   * Atualiza o ficheiro do relógio e publica o novo segundo aos browsers.
   * Totalmente em memória (RAM): zero queries SQLite e zero I/O desnecessário.
   */
  tickClock(nowMs = Date.now()): void {
    const state = this.currentSession.state;
    if (!state) return;
    const currentSeconds = currentClockSeconds(state, nowMs);
    const clockChanged = this.lastTickClockSeconds !== currentSeconds;
    if (!clockChanged && this.writer.lastError === null && this.writer.lastWriteAt !== null) return;

    this.writer.writeState(state, nowMs, false);

    if (clockChanged) {
      this.lastTickClockSeconds = currentSeconds;
      this.broadcast(this.snapshotFromSession(this.currentSession, nowMs));
    }
  }

  async stop(): Promise<void> {
    this.addLog({ category: "system", level: "info", message: "Server stopping." });
    this.obs.stop();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (this.authCleanupTimer) clearInterval(this.authCleanupTimer);
    this.authCleanupTimer = null;
    for (const controller of this.subscribers) {
      try {
        controller.close();
      } catch {
        // cliente já fechado
      }
    }
    this.subscribers.clear();
    if (this.server) {
      await this.server.stop(true);
      this.server = null;
    }
  }

  /**
   * Aplica um comando internamente (sem autenticação/versão).
   */
  applyCommandAction(action: MatchdayCommandAction): MatchdaySnapshot {
    if (!this.currentSession.state) return this.snapshot();
    const nowMs = Date.now();
    const result = applyCommand(this.currentSession.state, this.currentSession.history, action, new Date(nowMs).toISOString());
    if (!result.applied) return this.snapshot();
    this.store.commit(result.state, result.history);
    this.currentSession = { state: result.state, history: result.history };
    this.lastTickClockSeconds = currentClockSeconds(result.state, nowMs);
    this.writer.writeState(result.state, nowMs, false);
    this.addLog({ category: "match", level: "info", message: this.describeMatchAction(action, result.state) });
    const snapshot = this.snapshotFromSession(this.currentSession, nowMs);
    this.broadcast(snapshot);
    return snapshot;
  }


  private obsConfig(): ObsConfig {
    return this.config.obs ?? DEFAULT_OBS_CONFIG;
  }

  private obsSettings(): Record<string, unknown> {
    const config = this.obsConfig();
    return {
      enabled: config.enabled,
      host: config.host,
      backupHost: config.backupHost ?? "",
      port: config.port,
      passwordSet: Boolean(config.password),
      executablePath: config.executablePath ?? "",
      scenes: config.scenes,
      sceneLabels: config.sceneLabels ?? {},
      previewProjector: config.previewProjector ?? DEFAULT_OBS_CONFIG.previewProjector!,
    };
  }

  private updateObsSettings(body: unknown, isLocal: boolean): Record<string, unknown> {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "Invalid OBS configuration.");
    }
    const source = body as Record<string, unknown>;
    if (source.enabled !== undefined && typeof source.enabled !== "boolean") {
      throw new HttpError(400, "OBS enabled must be a boolean.");
    }
    let validatedHost: string | undefined;
    if (source.host !== undefined) {
      if (typeof source.host !== "string" || !source.host.trim()) {
        throw new HttpError(400, "OBS host is required.");
      }
      validatedHost = source.host.trim();
      if (!isValidObsHost(validatedHost)) {
        throw new HttpError(400, "OBS host must be a valid IP address or hostname.");
      }
    }
    let validatedBackupHost: string | undefined;
    if (source.backupHost !== undefined) {
      if (typeof source.backupHost !== "string") {
        throw new HttpError(400, "OBS backupHost is invalid.");
      }
      validatedBackupHost = source.backupHost.trim();
      if (validatedBackupHost.length > 0 && !isValidObsHost(validatedBackupHost)) {
        throw new HttpError(400, "OBS backupHost must be a valid IP address or hostname.");
      }
    }
    let validatedPort: number | undefined;
    if (source.port !== undefined) {
      const parsedPort = typeof source.port === "number"
        ? source.port
        : typeof source.port === "string" && source.port.trim() !== ""
          ? Number(source.port)
          : NaN;
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new HttpError(400, "OBS port is invalid.");
      }
      validatedPort = parsedPort;
    }
    if (source.password !== undefined && typeof source.password !== "string") {
      throw new HttpError(400, "OBS password is invalid.");
    }
    let validatedExecutablePath: string | undefined;
    if (source.executablePath !== undefined) {
      if (typeof source.executablePath !== "string") {
        throw new HttpError(400, "OBS executable path is invalid.");
      }
      validatedExecutablePath = validateObsExecutablePath(source.executablePath);
    }
    const current = this.obsConfig();
    const nextHost = validatedHost ?? current.host;
    const nextBackupHost = validatedBackupHost ?? (current.backupHost ?? "");
    const nextPort = validatedPort ?? current.port;
    const nextExecutablePath = validatedExecutablePath ?? (current.executablePath ?? "");
    const connectionTargetChanged =
      nextHost !== current.host ||
      nextBackupHost !== (current.backupHost ?? "") ||
      nextPort !== current.port;
    const executablePathChanged = nextExecutablePath !== (current.executablePath ?? "");
    if (!isLocal && (connectionTargetChanged || executablePathChanged)) {
      throw new HttpError(
        403,
        "Changing OBS host, backupHost, port, or executablePath is only allowed on the host computer (127.0.0.1).",
      );
    }
    const projectorPatch = source.previewProjector;
    if (
      projectorPatch !== undefined &&
      (!projectorPatch || typeof projectorPatch !== "object" || Array.isArray(projectorPatch))
    ) {
      throw new HttpError(400, "OBS preview projector settings are invalid.");
    }
    const currentProjector = current.previewProjector ?? DEFAULT_OBS_CONFIG.previewProjector!;
    const projectorSource = projectorPatch as Record<string, unknown> | undefined;
    if (projectorSource?.enabled !== undefined && typeof projectorSource.enabled !== "boolean") {
      throw new HttpError(400, "OBS preview projector enabled must be a boolean.");
    }
    if (
      projectorSource?.monitorIndex !== undefined &&
      (!Number.isInteger(projectorSource.monitorIndex) || Number(projectorSource.monitorIndex) < -1 || Number(projectorSource.monitorIndex) > 1024)
    ) {
      throw new HttpError(400, "OBS preview projector monitorIndex is invalid.");
    }
    if (projectorSource?.autoOpen !== undefined && typeof projectorSource.autoOpen !== "boolean") {
      throw new HttpError(400, "OBS preview projector autoOpen must be a boolean.");
    }
    const previewProjector = {
      enabled: projectorSource?.enabled ?? currentProjector.enabled,
      monitorIndex: projectorSource?.monitorIndex ?? currentProjector.monitorIndex,
      autoOpen: projectorSource?.autoOpen ?? currentProjector.autoOpen,
    };
    const scenePatch = source.scenes;
    if (scenePatch !== undefined && (!scenePatch || typeof scenePatch !== "object" || Array.isArray(scenePatch))) {
      throw new HttpError(400, "OBS scenes are invalid.");
    }
    const sceneLabelsPatch = source.sceneLabels;
    if (
      sceneLabelsPatch !== undefined &&
      (!sceneLabelsPatch || typeof sceneLabelsPatch !== "object" || Array.isArray(sceneLabelsPatch))
    ) {
      throw new HttpError(400, "OBS scene labels are invalid.");
    }
    const scenes = { ...current.scenes, ...(scenePatch as Record<string, unknown> | undefined) };
    const removeSceneKeys = source.removeSceneKeys;
    if (removeSceneKeys !== undefined && (!Array.isArray(removeSceneKeys) || removeSceneKeys.some((key) => typeof key !== "string"))) {
      throw new HttpError(400, "OBS scene removals are invalid.");
    }
    for (const key of (removeSceneKeys as string[] | undefined) ?? []) {
      if (!isValidObsSceneKey(key)) throw new HttpError(400, `The OBS scene '${key}' is invalid.`);
      delete scenes[key];
    }
    for (const [key, value] of Object.entries(scenes)) {
      if (!isValidObsSceneKey(key) || typeof value !== "string" || !value.trim()) {
        throw new HttpError(400, `The OBS scene '${key}' is invalid.`);
      }
    }
    const sceneLabels = { ...(current.sceneLabels ?? {}), ...(sceneLabelsPatch as Record<string, unknown> | undefined) };
    const removeSceneLabelKeys = source.removeSceneLabelKeys;
    if (removeSceneLabelKeys !== undefined && (!Array.isArray(removeSceneLabelKeys) || removeSceneLabelKeys.some((key) => typeof key !== "string"))) {
      throw new HttpError(400, "OBS scene label removals are invalid.");
    }
    for (const key of (removeSceneLabelKeys as string[] | undefined) ?? []) {
      if (!isValidObsSceneKey(key)) throw new HttpError(400, `The OBS scene label '${key}' is invalid.`);
      delete sceneLabels[key];
    }
    for (const [key, value] of Object.entries(sceneLabels)) {
      if (!isValidObsSceneKey(key) || typeof value !== "string" || !value.trim()) {
        throw new HttpError(400, `The OBS scene label '${key}' is invalid.`);
      }
    }
    // Clear stored password whenever host/backupHost/port changes unless a new
    // non-empty password is supplied in the same request.
    const nextPassword =
      typeof source.password === "string" && source.password.length > 0
        ? source.password
        : connectionTargetChanged
          ? ""
          : current.password;
    const next = normalizeObsConfig({
      enabled: source.enabled,
      host: nextHost,
      backupHost: nextBackupHost,
      port: nextPort,
      executablePath: nextExecutablePath,
      password: nextPassword,
      scenes,
      sceneLabels,
      previewProjector,
    }, current);
    saveObsConfig(this.config, next);
    this.config.obs = next;
    this.obs.reconfigure(next);
    this.addLog({ category: "obs", level: "info", message: "OBS settings updated." });
    return this.obsSettings();
  }

  private async handle(request: Request, server: BunServer): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (isMutatingMethod(request.method)) {
        assertSameOriginRequest(request, url);
      }
      if ((path === "/" || path === "/index.html") && (request.method === "GET" || request.method === "HEAD")) {
        return htmlResponse(request);
      }
      if (path === "/sw.js" && (request.method === "GET" || request.method === "HEAD")) {
        return serviceWorkerResponse(SW_SCRIPT);
      }
      if (path === "/api/ping" && (request.method === "GET" || request.method === "HEAD")) {
        return new Response(null, {
          status: 204,
          headers: {
            ...SECURITY_RESPONSE_HEADERS,
            "Cache-Control": "no-store",
          },
        });
      }
      if (path === "/api/auth" && request.method === "POST") {
        return await this.auth(request, server);
      }
      if (path === "/api/auth/local" && request.method === "POST") {
        return this.authLocal(request, server);
      }
      if (path === "/api/state" && request.method === "GET") {
        this.requireAuth(request, url);
        const snapshot = this.snapshot();
        return jsonResponse({ ...snapshot, setupAllowed: this.localCheck(request, server) });
      }
      if (path === "/api/stream" && request.method === "GET") {
        // EventSource cannot attach an Authorization header, so this is the
        // only route that accepts the session token in the query string.
        this.requireAuth(request, url, true);
        // SSE is intentionally long-lived. Without this, Bun closes a quiet
        // stream after its default 10-second idle timeout.
        server.timeout(request, 0);
        return this.streamResponse();
      }
      if (path === "/api/obs/settings" && request.method === "GET") {
        this.requireAuth(request, url);
        return jsonResponse({ settings: this.obsSettings() });
      }
      if (path === "/api/obs/settings" && request.method === "PUT") {
        this.requireAuth(request, url);
        return jsonResponse({
          settings: this.updateObsSettings(await jsonObject(request), this.localCheck(request, server)),
          obs: this.obs.status(),
        });
      }
      if (path === "/api/obs/test" && request.method === "POST") {
        this.requireAuth(request, url);
        return jsonResponse({ obs: await this.runObsAction(() => this.obs.testConnection()) });
      }
      if (path === "/api/obs/focus" && request.method === "POST") {
        this.requireAuth(request, url);
        const focused = this.focusObsProcess();
        if (!focused) {
          this.addLog({ category: "obs", level: "warning", message: "OBS window could not be brought to the foreground." });
          throw new HttpError(409, "The OBS window was not found. Open OBS first.", { obs: this.obs.status() });
        }
        this.addLog({ category: "obs", level: "success", message: "OBS window brought to the foreground." });
        return jsonResponse({ focused: true, obs: this.obs.status() });
      }
      if (path === "/api/obs/retry" && request.method === "POST") {
        this.requireAuth(request, url);
        return jsonResponse({
          obs: await this.runObsAction(() => {
            this.obs.start();
            return this.obs.testConnection();
          }),
        });
      }
      if (path === "/api/obs/launch" && request.method === "POST") {
        this.requireAuth(request, url);
        try {
          const result = this.launchObs();
          this.addLog({
            category: "obs",
            level: result.alreadyRunning ? "info" : "success",
            message: result.alreadyRunning
              ? result.processState === "hidden"
                ? "An OBS process was found without a visible window; no second instance was started."
                : "OBS was already running; connection check requested."
              : `OBS started from ${result.executablePath}.`,
          });
          return jsonResponse({ ...result, obs: this.obs.status() });
        } catch (error) {
          const message = error instanceof Error ? error.message : "OBS could not be started.";
          this.addLog({ category: "obs", level: "error", message: `OBS launch failed: ${message}` });
          throw new HttpError(503, message, { obs: this.obs.status() });
        }
      }
      if (path === "/api/obs/preview-projector" && request.method === "POST") {
        this.requireAuth(request, url);
        const projector = this.obsConfig().previewProjector ?? DEFAULT_OBS_CONFIG.previewProjector!;
        if (!projector.enabled) throw new HttpError(409, "The OBS preview projector is disabled in the configuration.");
        const result = await this.runObsAction(() => this.obs.openPreviewProjector());
        return jsonResponse({ ...result, obs: this.obs.status() });
      }
      if (path === "/api/obs/provision" && request.method === "POST") {
        this.requireAuth(request, url);
        const files = buildObsScoreboardFiles(this.config);
        const result = await this.runObsAction(() => this.obs.provisionScoreboardSources(files));
        this.addLog({
          category: "obs",
          level: "success",
          message: `OBS scoreboard sources provisioned in "${result.sceneName}" (${result.created} created, ${result.updated} updated).`,
        });
        return jsonResponse({ ...result, obs: this.obs.status() });
      }
      if (path === "/api/obs/scene-template" && request.method === "GET") {
        this.requireAuth(request, url);
        const template = buildObsSceneCollectionTemplate(this.config);
        return new Response(`${JSON.stringify(template, null, 2)}\n`, {
          headers: {
            ...SECURITY_RESPONSE_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": 'attachment; filename="matchday-obs-scenes.json"',
            "Cache-Control": "no-store",
          },
        });
      }
      if (path === "/api/obs/websocket-config" && request.method === "GET") {
        this.requireAuth(request, url);
        if (!this.localCheck(request, server)) {
          throw new HttpError(403, "OBS local configuration check is only allowed on the host computer (127.0.0.1).");
        }
        return jsonResponse({ config: inspectObsWebSocketConfig() });
      }
      if (path === "/api/obs/enable-websocket" && request.method === "POST") {
        this.requireAuth(request, url);
        if (!this.localCheck(request, server)) {
          throw new HttpError(403, "OBS WebSocket auto-configuration is only allowed on the host computer (127.0.0.1).");
        }
        const status = this.obs.status();
        if (status.processState === "visible" || status.processState === "hidden") {
          throw new HttpError(409, "Close OBS Studio first before updating its WebSocket config on disk, then relaunch OBS.");
        }
        const obsCfg = this.obsConfig();
        const result = enableObsWebSocketConfig(obsCfg.port, obsCfg.password);
        this.addLog({
          category: "obs",
          level: "success",
          message: `OBS WebSocket enabled on port ${obsCfg.port} in ${result.configPath}.`,
        });
        return jsonResponse({ config: result });
      }
      if (path === "/api/logs" && request.method === "GET") {
        this.requireAuth(request, url);
        const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
        const limit = Number.isInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 1_000)
          : 100;
        return jsonResponse(this.logStore.list({ limit, ...parseLogFilters(url) }));
      }
      if (path === "/api/logs/export" && request.method === "GET") {
        this.requireAuth(request, url);
        const date = new Date().toISOString().slice(0, 10);
        return textResponse(
          this.logStore.exportText(parseLogFilters(url)),
          {
            "Content-Disposition": `attachment; filename="matchday-events-${date}.log"`,
          },
        );
      }
      if (path === "/api/diagnostics/export" && request.method === "GET") {
        this.requireAuth(request, url);
        const bundle = await this.buildDiagnosticsBundle();
        return new Response(`${JSON.stringify(bundle, null, 2)}\n`, {
          headers: {
            ...SECURITY_RESPONSE_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": 'attachment; filename="matchday-diagnostics.json"',
            "Cache-Control": "no-store",
          },
        });
      }
      if (path === "/api/updates/check" && request.method === "GET") {
        this.requireAuth(request, url);
        return jsonResponse(await this.checkForUpdates());
      }
      if (path === "/api/plays" && request.method === "GET") {
        this.requireAuth(request, url);
        return jsonResponse({ plays: this.store.listPlays() });
      }
      if (path === "/api/plays" && request.method === "POST") {
        this.requireAuth(request, url);
        const body = await jsonObject(request) as { type?: unknown; side?: unknown; note?: unknown };
        return jsonResponse(this.handleAddPlay(body), 201);
      }
      if (path === "/api/plays" && request.method === "DELETE") {
        this.requireAuth(request, url);
        this.store.clearPlays();
        const plays: MatchPlay[] = [];
        this.broadcastPlays(plays);
        return jsonResponse({ ok: true, plays });
      }
      if (path === "/api/plays/export" && request.method === "GET") {
        this.requireAuth(request, url);
        const format = url.searchParams.get("format") === "csv" ? "csv" : "txt";
        const date = new Date().toISOString().slice(0, 10);
        const content = this.exportPlays(format);
        return new Response(content, {
          status: 200,
          headers: {
            ...SECURITY_RESPONSE_HEADERS,
            "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Disposition": `attachment; filename="matchday-plays-${date}.${format}"`,
          },
        });
      }
      const playIdMatch = path.match(/^\/api\/plays\/(\d+)$/);
      if (playIdMatch) {
        this.requireAuth(request, url);
        const playId = Number(playIdMatch[1]);
        if (!Number.isInteger(playId) || playId <= 0) {
          throw new HttpError(400, "Invalid play id.");
        }
        if (request.method === "PATCH") {
          const body = await jsonObject(request) as { note?: unknown };
          if (typeof body.note !== "string") throw new HttpError(400, "Invalid note.");
          const updated = this.store.updatePlayNote(playId, body.note);
          if (!updated) throw new HttpError(404, "Play not found.");
          const plays = this.store.listPlays();
          this.broadcastPlays(plays);
          return jsonResponse({ play: updated, plays });
        }
        if (request.method === "DELETE") {
          const deleted = this.store.deletePlay(playId);
          if (!deleted) throw new HttpError(404, "Play not found.");
          const plays = this.store.listPlays();
          this.broadcastPlays(plays);
          return jsonResponse({ ok: true, plays });
        }
      }
      if (path === "/api/command" && request.method === "POST") {
        this.requireAuth(request, url);
        const body = await jsonObject(request) as { baseVersion?: unknown; action?: unknown };
        return this.handleCommand(body);
      }
      if (path === "/api/obs/scene" && request.method === "POST") {
        this.requireAuth(request, url);
        const body = await jsonObject(request) as { sceneKey?: unknown };
        if (
          typeof body.sceneKey !== "string" ||
          !Object.prototype.hasOwnProperty.call(this.obsConfig().scenes, body.sceneKey)
        ) {
          throw new HttpError(400, "Invalid OBS scene.");
        }
        const result = await this.runObsAction(() => this.obs.setScene(body.sceneKey as ObsSceneKey));
        return jsonResponse({ ...result, obs: this.obs.status() });
      }
      if (path === "/api/setup" && request.method === "POST") {
        this.requireAuth(request, url);
        if (!this.localCheck(request, server)) {
          throw new HttpError(403, "Initial setup can only be completed on the host computer (127.0.0.1).");
        }
        const body = await jsonObject(request) as { homeTeam?: unknown; awayTeam?: unknown };
        return jsonResponse(this.handleSetup(body));
      }
      if (path === "/api/tailscale" && request.method === "GET") {
        this.requireAuth(request, url);
        const port = server.port ?? this.config.port;
        const status = await this.getCachedTailscaleStatus(port);
        return jsonResponse({
          ...status,
          lanUrls: getLanUrls(port),
          autoFunnel: Boolean(this.config.tailscale?.autoFunnel),
        });
      }
      if (path === "/api/tailscale/funnel" && request.method === "POST") {
        this.requireAuth(request, url);
        if (!this.localCheck(request, server)) {
          throw new HttpError(403, "Tailscale Funnel can only be configured on the host computer (127.0.0.1).");
        }
        const body = await jsonObject(request) as { enabled?: unknown };
        if (typeof body.enabled !== "boolean") {
          throw new HttpError(400, "Invalid enabled flag.");
        }
        const port = server.port ?? this.config.port;
        this.tailscaleCache = null;
        const status = await this.configureTailscaleFunnel(port, body.enabled);
        this.tailscaleCache = { port, checkedAt: Date.now(), status };
        if (!status.error) {
          this.config.tailscale = { autoFunnel: body.enabled };
          try {
            saveTailscaleConfig(this.config, { autoFunnel: body.enabled });
          } catch {
            // Non-fatal if config file is read-only
          }
        }
        this.addLog({
          category: "system",
          level: status.error ? "warning" : "info",
          message: status.error
            ? `Tailscale Funnel error: ${status.error}`
            : body.enabled
              ? "Tailscale Funnel enabled."
              : "Tailscale Funnel disabled.",
        });
        return jsonResponse({
          tailscale: {
            ...status,
            lanUrls: getLanUrls(port),
            autoFunnel: Boolean(this.config.tailscale?.autoFunnel),
          },
        });
      }
      if (path === "/api/health" && request.method === "GET") {
        if (this.isAuthenticated(request)) {
          return jsonResponse(await this.health());
        }
        return jsonResponse(this.minimalHealth());
      }
      return jsonResponse({ error: "Not found." }, 404);
    } catch (error) {
      if (error instanceof HttpError) {
        return jsonResponse({ error: error.message, ...error.extra }, error.status);
      }
      if (error instanceof ConflictError) {
        return jsonResponse(
          { error: "The match state changed on another device.", snapshot: this.snapshot() },
          409,
        );
      }
      console.error(`[api] ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      return jsonResponse({ error: "Internal error." }, 500);
    }
  }

  private handleCommand(
    body: { baseVersion?: unknown; action?: unknown },
  ): Response {
    const baseVersion = Number(body.baseVersion);
    const action = body.action as MatchdayCommandAction | undefined;
    if (!Number.isInteger(baseVersion) || baseVersion < 1) {
      throw new HttpError(400, "baseVersion is invalid.");
    }
    if (!isMatchdayCommandAction(action)) {
      throw new HttpError(400, "Invalid action.");
    }
    const session = this.currentSession;
    if (!session.state) {
      throw new HttpError(404, "No active match. Configure the teams first.");
    }
    if (baseVersion !== session.state.version) {
      throw new HttpError(409, "The match state changed on another device.", { snapshot: this.snapshot() });
    }
    return jsonResponse(this.applyCommandAction(action));
  }

  private handleSetup(body: { homeTeam?: unknown; awayTeam?: unknown }): MatchdaySnapshot {
    const homeTeam = normalizeTeamName(String(body.homeTeam ?? ""));
    const awayTeam = normalizeTeamName(String(body.awayTeam ?? ""));
    if (!homeTeam || !awayTeam) {
      throw new HttpError(422, "Enter both teams.");
    }
    const session = this.currentSession;
    const now = new Date().toISOString();
    const nowMs = Date.parse(now);
    let state: MatchdayState;
    let history: MatchdayState[];
    if (!session.state) {
      state = createInitialState(homeTeam, awayTeam, now);
      history = [];
    } else {
      const next = applyCommand(session.state, session.history, { type: "SET_TEAMS", homeTeam, awayTeam }, now);
      if (!next.applied) return this.snapshot();
      state = next.state;
      history = next.history;
    }
    this.store.commit(state, history);
    this.currentSession = { state, history };
    this.lastTickClockSeconds = currentClockSeconds(state, nowMs);
    this.writer.writeState(state, nowMs, true);
    const snapshot = this.snapshotFromSession(this.currentSession, nowMs);
    this.addLog({ category: "match", level: "success", message: `Match configured: ${homeTeam} vs ${awayTeam}.` });
    this.broadcast(snapshot);
    return snapshot;
  }

  async health(): Promise<HealthReport> {
    await this.obs.refreshProcessStateAsync();
    await this.obs.refreshPreviewProjectorState();
    let filesOk = true;
    let lastError: string | null = null;
    if (this.writer.lastError) {
      filesOk = false;
      lastError = this.writer.lastError;
    }
    const state = this.currentSession.state;
    const obs = this.obs.status();
    const serverNowMs = Date.now();
    return {
      checkedAt: new Date(serverNowMs).toISOString(),
      status: filesOk && (!obs.enabled || obs.connected) ? "ok" : "degraded",
      uptime: process.uptime(),
      stateVersion: state?.version ?? null,
      filesOk,
      lastError,
      lastWriteAt: this.writer.lastWriteAt ? new Date(this.writer.lastWriteAt).toISOString() : null,
      obs,
      version: APP_VERSION,
      port: this.port,
      serverNowMs,
      connectedClients: this.subscribers.size,
    };
  }

  private launchObs(): ObsLaunchResult {
    const config = this.obsConfig();
    if (!config.enabled) throw new Error("OBS integration is disabled in the configuration.");
    const result = this.launchObsProcess(config.executablePath);
    // The background reconnect is normally already active, but starting it
    // here also covers an OBS connection that was reconfigured moments ago.
    this.obs.start();
    return result;
  }

  private async runObsAction<T>(action: () => T | Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      throw new HttpError(503, error instanceof Error ? error.message : "OBS unavailable.", {
        obs: this.obs.status(),
      });
    }
  }

  private addLog(event: AppLogEvent): void {
    this.logStore.add(event);
  }

  private describeMatchAction(action: MatchdayCommandAction, state: MatchdayState): string {
    switch (action.type) {
      case "SCORE":
      case "SET_SCORE":
        return `Score updated: ${state.homeTeam} ${state.homeScore}–${state.awayScore} ${state.awayTeam}.`;
      case "SET_TEAMS":
        return `Teams updated: ${state.homeTeam} vs ${state.awayTeam}.`;
      case "SET_PERIOD":
        return `Period changed to ${state.period}.`;
      case "START_CLOCK":
        return "Match clock started.";
      case "PAUSE_CLOCK":
        return "Match clock paused.";
      case "SET_CLOCK":
        return "Match clock set manually.";
      case "ADJUST_CLOCK":
        return "Match clock adjusted.";
      case "SWITCH_SIDES":
        return "Teams switched sides.";
      case "UNDO":
        return "Last match action undone.";
      case "RESET":
        return "Match reset.";
    }
  }

  private minimalHealth(): { status: "ok" | "degraded"; version: string } {
    const filesOk = this.writer.lastError === null;
    const obs = this.obs.status();
    return {
      status: filesOk && (!obs.enabled || obs.connected) ? "ok" : "degraded",
      version: APP_VERSION,
    };
  }

  private isAuthenticated(request: Request): boolean {
    const token = bearerToken(request);
    if (!token) return false;
    return verifyToken(token, this.config.tokenSecret).ok;
  }

  private requireAuth(request: Request, url: URL, allowQueryToken = false): void {
    const token = bearerToken(request) ?? (allowQueryToken ? url.searchParams.get("token") : null);
    if (!token) throw new HttpError(401, "Authentication required.");
    const result = verifyToken(token, this.config.tokenSecret);
    if (!result.ok) {
      throw new HttpError(401, tokenErrorLabel(result));
    }
  }

  private cleanupAuthAttempts(now = Date.now()): void {
    for (const [attemptKey, attempt] of this.authAttempts) {
      if (attempt.resetAt <= now && attempt.lockedUntil <= now && attempt.backoffUntil <= now) {
        this.authAttempts.delete(attemptKey);
      }
    }
  }

  private setAuthAttempt(key: string, attempt: AuthAttempt, now: number): void {
    if (!this.authAttempts.has(key) && this.authAttempts.size >= MAX_AUTH_ATTEMPTS_ENTRIES) {
      this.cleanupAuthAttempts(now);
      while (this.authAttempts.size >= MAX_AUTH_ATTEMPTS_ENTRIES) {
        const oldestKey = this.authAttempts.keys().next().value;
        if (oldestKey === undefined) break;
        this.authAttempts.delete(oldestKey);
      }
    }
    this.authAttempts.set(key, attempt);
  }

  private async auth(request: Request, server: BunServer): Promise<Response> {
    const body = await jsonObject(request);
    const key = requestKey(request, server);
    const now = Date.now();
    this.cleanupAuthAttempts(now);
    const stored = this.authAttempts.get(key);
    const attempt = stored && (stored.resetAt > now || stored.lockedUntil > now || stored.backoffUntil > now)
      ? stored
      : undefined;
    if (attempt && attempt.lockedUntil > now) {
      const seconds = Math.ceil((attempt.lockedUntil - now) / 1000);
      return jsonResponse({ error: `Too many attempts. Try again in ${seconds}s.` }, 429);
    }
    const pin = body.pin;
    if (typeof pin !== "string" || !(await verifyAccessPasswordAsync(pin, this.config.accessPinHash))) {
      const current: AuthAttempt = attempt
        ? {
            count: attempt.resetAt > now ? attempt.count : 0,
            resetAt: attempt.resetAt > now ? attempt.resetAt : now + AUTH_WINDOW_MS,
            lockedUntil: attempt.lockedUntil,
            lockouts: attempt.backoffUntil > now ? attempt.lockouts : 0,
            backoffUntil: attempt.backoffUntil,
          }
        : { count: 0, resetAt: now + AUTH_WINDOW_MS, lockedUntil: 0, lockouts: 0, backoffUntil: 0 };
      current.count += 1;
      if (current.count >= MAX_AUTH_ATTEMPTS) {
        current.lockouts += 1;
        const lockDuration = Math.min(AUTH_LOCK_MS * (2 ** (current.lockouts - 1)), MAX_AUTH_LOCK_MS);
        current.lockedUntil = now + lockDuration;
        current.resetAt = Math.max(current.resetAt, current.lockedUntil);
        current.backoffUntil = current.lockedUntil + Math.max(AUTH_WINDOW_MS * 2, lockDuration);
        current.count = 0;
      }
      this.setAuthAttempt(key, current, now);
      return jsonResponse({ error: "Incorrect PIN." }, 401);
    }
    this.authAttempts.delete(key);
    const token = signToken(this.config.tokenSecret, this.config.tokenTtlMs);
    return jsonResponse({ token, expiresAt: now + this.config.tokenTtlMs });
  }

  private authLocal(request: Request, server: BunServer): Response {
    if (!this.localCheck(request, server)) {
      throw new HttpError(403, "Local auto-login is only allowed on the host computer (127.0.0.1).");
    }
    const now = Date.now();
    const token = signToken(this.config.tokenSecret, this.config.tokenTtlMs);
    return jsonResponse({ token, expiresAt: now + this.config.tokenTtlMs, local: true });
  }

  private async buildDiagnosticsBundle(): Promise<Record<string, unknown>> {
    const health = await this.health();
    let sanitizedConfig: Record<string, unknown> | null = null;
    try {
      const raw: Record<string, unknown> = existsSync(this.config.configPath)
        ? (JSON.parse(readFileSync(this.config.configPath, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>)
        : {
            outputDir: this.config.outputDir,
            files: this.config.files,
            openBrowserOnStart: this.config.openBrowserOnStart,
            port: this.config.port,
            bind: this.config.bind,
            obs: this.config.obs,
            tailscale: this.config.tailscale,
          };
      const obsCopy = raw.obs && typeof raw.obs === "object" && !Array.isArray(raw.obs)
        ? { ...(raw.obs as Record<string, unknown>) }
        : undefined;
      if (obsCopy && "password" in obsCopy) {
        obsCopy.password = obsCopy.password ? "[REDACTED]" : "";
      }
      sanitizedConfig = {
        ...raw,
        accessPinHash: "[REDACTED]",
        tokenSecret: "[REDACTED]",
        ...(obsCopy ? { obs: obsCopy } : {}),
      };
      delete sanitizedConfig.pinHash;
    } catch {
      sanitizedConfig = null;
    }

    let logTail: string[] = [];
    const logPath = join(dirname(this.config.configPath), "matchday.log");
    try {
      if (existsSync(logPath)) {
        const lines = readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
        logTail = lines.slice(-400);
      }
    } catch {
      logTail = [];
    }

    return {
      exportedAt: new Date().toISOString(),
      version: APP_VERSION,
      platform: process.platform,
      arch: process.arch,
      health,
      config: sanitizedConfig,
      recentEvents: this.logStore.list({ limit: 200 }).logs,
      logTail,
    };
  }

  private cachedUpdateResult: { checkedAt: number; payload: UpdateCheckPayload } | null = null;
  private tailscaleCache: { port: number; checkedAt: number; status: TailscaleStatus } | null = null;
  private tailscaleInFlight: Promise<TailscaleStatus> | null = null;

  private async getCachedTailscaleStatus(port: number): Promise<TailscaleStatus> {
    const now = Date.now();
    if (
      this.tailscaleCache &&
      this.tailscaleCache.port === port &&
      now - this.tailscaleCache.checkedAt < 8_000
    ) {
      return this.tailscaleCache.status;
    }
    if (this.tailscaleInFlight) {
      return await this.tailscaleInFlight;
    }
    const pending = this.fetchTailscaleStatus(port)
      .then((status) => {
        this.tailscaleCache = { port, checkedAt: Date.now(), status };
        return status;
      })
      .finally(() => {
        this.tailscaleInFlight = null;
      });
    this.tailscaleInFlight = pending;
    return await pending;
  }

  private async checkForUpdates(): Promise<UpdateCheckPayload> {
    const now = Date.now();
    if (this.cachedUpdateResult && now - this.cachedUpdateResult.checkedAt < 15 * 60_000) {
      return this.cachedUpdateResult.payload;
    }

    const fallback: UpdateCheckPayload = {
      currentVersion: APP_VERSION,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: "https://github.com/antonionevesss/matchscore/releases",
      downloadUrl: null,
    };

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4_000);
      const res = await fetch("https://api.github.com/repos/antonionevesss/matchscore/releases/latest", {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `MatchdayControl/${APP_VERSION}`,
        },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (!res.ok) {
        this.cachedUpdateResult = { checkedAt: now, payload: fallback };
        return fallback;
      }

      const data = (await res.json()) as {
        tag_name?: string;
        html_url?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const tag = String(data.tag_name ?? "").replace(/^v/i, "").trim();
      const installerAsset = (data.assets ?? []).find((a) =>
        String(a.name ?? "").toLowerCase().endsWith("-setup.exe") ||
        String(a.name ?? "").toLowerCase().endsWith(".exe"),
      );
      const zipAsset = (data.assets ?? []).find((a) =>
        String(a.name ?? "").toLowerCase().endsWith(".zip"),
      );
      const payload: UpdateCheckPayload = {
        currentVersion: APP_VERSION,
        latestVersion: tag || null,
        updateAvailable: Boolean(tag && isNewerSemver(tag, APP_VERSION)),
        releaseUrl: data.html_url || fallback.releaseUrl,
        downloadUrl: installerAsset?.browser_download_url || zipAsset?.browser_download_url || data.html_url || null,
      };
      this.cachedUpdateResult = { checkedAt: now, payload };
      return payload;
    } catch {
      return fallback;
    }
  }

  private streamResponse(): Response {
    if (this.subscribers.size >= MAX_SSE_SUBSCRIBERS) {
      throw new HttpError(503, "Too many active event streams.");
    }
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    return new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          streamController = controller;
          this.subscribers.add(controller);
          controller.enqueue(
            SSE_ENCODER.encode(
              `retry: 1000\nevent: state\ndata: ${JSON.stringify(this.snapshot())}\n\nevent: plays\ndata: ${JSON.stringify({ plays: this.store.listPlays() })}\n\nevent: clients\ndata: ${JSON.stringify({ count: this.subscribers.size })}\n\n`,
            ),
          );
          this.broadcastClients(controller);
        },
        cancel: () => {
          if (streamController) {
            this.subscribers.delete(streamController);
            this.broadcastClients();
          }
          streamController = null;
        },
      }, { highWaterMark: SSE_HIGH_WATER_MARK }),
      {
        headers: {
          ...SECURITY_RESPONSE_HEADERS,
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      },
    );
  }

  private broadcast(snapshot: MatchdaySnapshot): void {
    if (this.subscribers.size === 0) return;
    const payload = SSE_ENCODER.encode(`event: state\ndata: ${JSON.stringify(snapshot)}\n\n`);
    this.sendToSubscribers(payload);
  }

  private broadcastPlays(plays: MatchPlay[]): void {
    if (this.subscribers.size === 0) return;
    const payload = SSE_ENCODER.encode(`event: plays\ndata: ${JSON.stringify({ plays })}\n\n`);
    this.sendToSubscribers(payload);
  }

  private broadcastClients(skipController?: ReadableStreamDefaultController<Uint8Array>): void {
    if (this.subscribers.size === 0) return;
    const payload = SSE_ENCODER.encode(`event: clients\ndata: ${JSON.stringify({ count: this.subscribers.size })}\n\n`);
    for (const controller of this.subscribers) {
      if (controller === skipController) continue;
      try {
        if (controller.desiredSize !== null && controller.desiredSize <= 0) continue;
        controller.enqueue(payload);
      } catch {
        this.subscribers.delete(controller);
      }
    }
  }

  private handleAddPlay(body: { type?: unknown; side?: unknown; note?: unknown }): {
    play: MatchPlay;
    plays: MatchPlay[];
  } {
    if (!isMatchPlayType(body.type)) {
      throw new HttpError(400, "Invalid play type.");
    }
    const side = body.side === undefined ? "neutral" : body.side;
    if (!isMatchPlaySide(side)) {
      throw new HttpError(400, "Invalid play side.");
    }
    const state = this.currentSession.state;
    if (!state) {
      throw new HttpError(409, "No active match configured.");
    }
    const clockSeconds = currentClockSeconds(state, Date.now());
    const note = normalizePlayNote(body.note);
    const play = this.store.addPlay({
      type: body.type,
      side,
      period: state.period,
      clockSeconds,
      note,
    });
    const teamLabel =
      side === "home" ? state.homeTeam : side === "away" ? state.awayTeam : "GENERAL";
    this.addLog({
      category: "match",
      level: "info",
      message: `${formatPlayClock(clockSeconds)} [${state.period}] ${body.type} (${teamLabel})${note ? ` — ${note}` : ""}`,
    });
    const plays = this.store.listPlays();
    this.broadcastPlays(plays);
    return { play, plays };
  }

  private exportPlays(format: "txt" | "csv"): string {
    const plays = [...this.store.listPlays(2000)].reverse();
    const state = this.currentSession.state;
    const sideName = (side: MatchPlay["side"]) =>
      side === "home"
        ? (state?.homeTeam ?? "HOME")
        : side === "away"
          ? (state?.awayTeam ?? "AWAY")
          : "GENERAL";

    if (format === "csv") {
      const escapeCsv = (v: string) => `"${v.replaceAll('"', '""')}"`;
      const header = "time,period,type,team,note,created_at";
      const lines = plays.map((p) =>
        [
          formatPlayClock(p.clockSeconds),
          p.period,
          p.type,
          sideName(p.side),
          p.note,
          p.createdAt,
        ]
          .map((cell) => escapeCsv(String(cell)))
          .join(","),
      );
      return [header, ...lines].join("\n") + "\n";
    }

    if (plays.length === 0) return "";
    return (
      plays
        .map(
          (p) =>
            `${formatPlayClock(p.clockSeconds)} | ${p.period} | ${p.type} | ${sideName(p.side)}${
              p.note ? ` | ${p.note}` : ""
            }`,
        )
        .join("\n") + "\n"
    );
  }

  private sendToSubscribers(payload: Uint8Array): void {
    for (const controller of this.subscribers) {
      try {
        // Do not let a suspended/slow browser grow an unbounded stream queue.
        // EventSource reconnects automatically and receives a fresh snapshot.
        if (controller.desiredSize !== null && controller.desiredSize <= 0) {
          controller.error(new Error("SSE client is not consuming events."));
          this.subscribers.delete(controller);
          continue;
        }
        controller.enqueue(payload);
      } catch {
        this.subscribers.delete(controller);
      }
    }
  }

  private sendHeartbeat(): void {
    if (this.subscribers.size === 0) return;
    this.sendToSubscribers(
      SSE_ENCODER.encode(`event: heartbeat\ndata: ${JSON.stringify({ serverNowMs: Date.now() })}\n\n`),
    );
  }

}

const PROXY_FORWARDING_HEADERS = [
  "x-forwarded-for",
  "forwarded",
  "x-forwarded-host",
  "tailscale-funnel-request",
  "cf-connecting-ip",
] as const;

export function isLocalRequest(request: Request, server: BunServer): boolean {
  for (const header of PROXY_FORWARDING_HEADERS) {
    if (request.headers.has(header)) {
      return false;
    }
  }
  const ip = server.requestIP(request)?.address;
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function getLanUrls(port: number): string[] {
  const urls: string[] = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (name.toLowerCase().includes("tailscale")) continue;
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) continue;
      const parts = address.address.split(".").map(Number);
      const isTailscaleRange = parts.length === 4 && parts[0] === 100 && (parts[1] ?? 0) >= 64 && (parts[1] ?? 0) <= 127;
      if (isTailscaleRange) continue;
      urls.push(`http://${address.address}:${port}`);
    }
  }
  return urls;
}

function requestKey(request: Request, server: BunServer): string {
  return server.requestIP(request)?.address ?? "unknown";
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization?.toLowerCase().startsWith("bearer ")) return null;
  const token = authorization.slice(7).trim();
  return token || null;
}

function tokenErrorLabel(result: TokenVerification): string {
  if (result.ok) return "Invalid session.";
  return result.reason === "expired" ? "Session expired. Sign in again with the PIN." : "Invalid session.";
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...SECURITY_RESPONSE_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function textResponse(body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status: 200,
    headers: {
      ...SECURITY_RESPONSE_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
      ...headers,
    },
  });
}

async function jsonObject(request: Request): Promise<Record<string, unknown>> {
  assertJsonContentType(request);
  let body: unknown;
  try {
    body = await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new HttpError(400, "Invalid JSON body.");
    }
    throw error;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "The JSON body must be an object.");
  }
  return body as Record<string, unknown>;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isMutatingMethod(method: string): boolean {
  return MUTATING_METHODS.has(method.toUpperCase());
}

function assertSameOriginRequest(request: Request, url: URL): void {
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    throw new HttpError(403, "Cross-site requests are not allowed.");
  }
  const origin = request.headers.get("origin")?.trim();
  if (!origin) return;
  if (origin === "null") {
    throw new HttpError(403, "Cross-origin requests are not allowed.");
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new HttpError(403, "Cross-origin requests are not allowed.");
  }
  if (parsedOrigin.origin !== url.origin) {
    throw new HttpError(403, "Cross-origin requests are not allowed.");
  }
}

function assertJsonContentType(request: Request): void {
  const contentType = request.headers.get("content-type") ?? "";
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "application/json") {
    throw new HttpError(415, "Content-Type must be application/json.");
  }
}

const RFC1123_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const ALLOWED_OBS_EXECUTABLES = new Set(["obs64.exe", "obs.exe"]);

function isValidObsHost(value: string): boolean {
  if (!value || value.length > 253) return false;
  if (/[\s/?@#]/.test(value)) return false;
  if (isIP(value) !== 0) return true;
  if (value.includes(":")) return false;
  const labels = value.split(".");
  if (labels.some((label) => !RFC1123_LABEL_PATTERN.test(label))) return false;
  // Reject all-numeric final labels (e.g. malformed IPv4 like 999.999.999.999).
  if (/^\d+$/.test(labels[labels.length - 1] ?? "")) return false;
  return true;
}

function validateObsExecutablePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/[\0\r\n]/.test(trimmed)) {
    throw new HttpError(400, "OBS executable path is invalid.");
  }
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("/")) {
    throw new HttpError(400, "OBS executable path must be a local Windows path.");
  }
  const rawSegments = trimmed.split(/[\\/]+/);
  if (rawSegments.some((segment) => segment === "..")) {
    throw new HttpError(400, "OBS executable path cannot contain '..' segments.");
  }
  const normalized = win32.normalize(trimmed.replace(/\//g, "\\"));
  if (
    !/^[A-Za-z]:\\/.test(normalized) ||
    normalized.startsWith("\\\\") ||
    normalized.startsWith("/")
  ) {
    throw new HttpError(400, "OBS executable path must start with a local drive letter.");
  }
  const base = win32.basename(normalized).toLowerCase();
  if (!ALLOWED_OBS_EXECUTABLES.has(base)) {
    throw new HttpError(400, "OBS executable path must point to obs64.exe or obs.exe.");
  }
  return normalized;
}

function parseLogFilters(url: URL): Pick<LogQuery, "category" | "level" | "query"> {
  const categoryValue = url.searchParams.get("category");
  const levelValue = url.searchParams.get("level");
  let category: LogQuery["category"];
  let level: LogQuery["level"];
  if (categoryValue) {
    if (!isLogCategory(categoryValue)) throw new HttpError(400, "Invalid log category.");
    category = categoryValue;
  }
  if (levelValue) {
    if (!isLogLevel(levelValue)) throw new HttpError(400, "Invalid log level.");
    level = levelValue;
  }
  return {
    category,
    level,
    query: url.searchParams.get("q")?.trim() || undefined,
  };
}

function stripWeakPrefix(etag: string): string {
  return etag.startsWith("W/") ? etag.slice(2) : etag;
}

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const target = stripWeakPrefix(etag.trim());
  for (const rawCandidate of header.split(",")) {
    const candidate = rawCandidate.trim();
    if (candidate === "*") return true;
    if (stripWeakPrefix(candidate) === target) return true;
  }
  return false;
}

function acceptsGzip(request: Request): boolean {
  const header = request.headers.get("accept-encoding");
  if (!header) return false;
  for (const part of header.split(",")) {
    const [rawEncoding, ...params] = part.trim().toLowerCase().split(";");
    if (rawEncoding?.trim() !== "gzip") continue;
    let q = 1;
    for (const param of params) {
      const [key, val] = param.trim().split("=");
      if (key?.trim() === "q" && val !== undefined) {
        const parsed = Number(val.trim());
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q > 0) return true;
  }
  return false;
}

function htmlResponse(request: Request): Response {
  const baseHeaders: Record<string, string> = {
    ...SECURITY_RESPONSE_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-cache",
    ETag: UI_HTML_ETAG,
    Vary: "Accept-Encoding",
  };
  if (matchesIfNoneMatch(request.headers.get("if-none-match"), UI_HTML_ETAG)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }
  const useGzip = acceptsGzip(request);
  const body = useGzip ? UI_HTML_GZIP : UI_HTML_BYTES;
  const headers: Record<string, string> = {
    ...baseHeaders,
    "Content-Length": String(body.byteLength),
    ...(useGzip ? { "Content-Encoding": "gzip" } : {}),
  };
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers,
  });
}

function serviceWorkerResponse(script: string): Response {
  return new Response(script, {
    status: 200,
    headers: {
      ...SECURITY_RESPONSE_HEADERS,
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-cache",
      "Service-Worker-Allowed": "/",
    },
  });
}

interface UpdateCheckPayload {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  downloadUrl: string | null;
}

function isNewerSemver(candidate: string, current: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < 3; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}
