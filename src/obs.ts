import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_OBS_CONFIG, normalizeObsConfig, type ObsConfig } from "./config";
import type { AppLogEvent } from "./log";
import { type ObsProcessState } from "./obs-launcher";
import { inspectObsDesktopState, type ObsDesktopSnapshot } from "./windows-projector";

export type ObsSceneKey = string;
export interface PreviewProjectorResult {
  monitorIndex: number;
  alreadyOpen: boolean;
}

interface ObsWebSocketClientOptions {
  /** Hook kept injectable so the OBS protocol tests do not depend on a desktop. */
  detectPreviewProjectors?: () => Promise<number | null>;
  detectObsProcessStateAsync?: () => Promise<ObsProcessState>;
  onLog?: (event: AppLogEvent) => void;
  requestTimeoutMs?: number;
  connectionTimeoutMs?: number;
  healthCheckIntervalMs?: number;
  reconnectDelaysMs?: readonly number[];
  autoProjectorRetryDelaysMs?: readonly number[];
}

export interface ObsStatus {
  enabled: boolean;
  connected: boolean;
  host: string;
  backupHost: string;
  activeHost: string | null;
  port: number;
  passwordSet: boolean;
  scenes: ObsConfig["scenes"];
  sceneLabels: NonNullable<ObsConfig["sceneLabels"]>;
  previewProjector: NonNullable<ObsConfig["previewProjector"]>;
  /** True/false after Windows confirms the visible projector window; null is unknown. */
  previewProjectorOpen: boolean | null;
  /** Number of visible OBS preview projector windows in the last probe. */
  previewProjectorCount: number | null;
  /** When the Windows projector probe last completed. */
  previewProjectorLastCheckedAt: string | null;
  currentSceneName: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  reconnecting: boolean;
  reconnectAttempt: number;
  processState: ObsProcessState;
  processLastCheckedAt: string | null;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ObsMessage {
  op?: number;
  d?: {
    rpcVersion?: number;
    authentication?: { salt?: string; challenge?: string };
    requestId?: string;
    requestStatus?: { result?: boolean; comment?: string };
    responseData?: { sceneName?: string; currentProgramSceneName?: string };
    eventType?: string;
    eventData?: { sceneName?: string };
  };
}

const REQUEST_TIMEOUT_MS = 3_000;
const CONNECTION_TIMEOUT_MS = 5_000;
const CONNECTION_HEALTH_INTERVAL_MS = 5_000;
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 5_000, 10_000];
const AUTO_PROJECTOR_RETRY_DELAYS_MS = [1_000, 3_000, 10_000];

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function sha256Base64(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64");
}

function obsAuthentication(password: string, salt: string, challenge: string): string {
  const secret = sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}

export function isLocalObsHost(host: string): boolean {
  const normalized = String(host || "").trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "::ffff:127.0.0.1"
  );
}

function obsWebSocketUrl(host: string, port: number): string {
  const normalized = String(host || "").trim();
  if (!normalized || /[\s/?#@\\]/.test(normalized)) {
    throw new Error(`Invalid OBS WebSocket host: ${normalized || "(empty)"}`);
  }

  let authority: string;
  if (normalized.startsWith("[") || normalized.endsWith("]")) {
    if (!normalized.startsWith("[") || !normalized.endsWith("]")) {
      throw new Error(`Invalid OBS WebSocket host: ${normalized}`);
    }
    const inner = normalized.slice(1, -1);
    if (!inner || !/^[0-9a-fA-F:.]+$/.test(inner) || !inner.includes(":")) {
      throw new Error(`Invalid OBS WebSocket host: ${normalized}`);
    }
    authority = normalized;
  } else if (normalized.includes(":")) {
    const colonCount = (normalized.match(/:/g) ?? []).length;
    if (colonCount < 2 || !/^[0-9a-fA-F:.]+$/.test(normalized)) {
      throw new Error(`Invalid OBS WebSocket host: ${normalized}`);
    }
    authority = `[${normalized}]`;
  } else {
    if (!/^[A-Za-z0-9.-]+$/.test(normalized)) {
      throw new Error(`Invalid OBS WebSocket host: ${normalized}`);
    }
    authority = normalized;
  }

  const url = `ws://${authority}:${port}`;
  new URL(url);
  return url;
}

export class ObsWebSocketClient {
  private config: ObsConfig;
  private socket: WebSocket | null = null;
  private connecting: Promise<void> | null = null;
  private cancelConnecting: ((reason: Error) => void) | null = null;
  private connectionGeneration = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionHealthTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private stopped = false;
  private identified = false;
  private autoProjectorAttempted = false;
  private autoProjectorRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private autoProjectorRetryAttempt = 0;
  private previewProjectorRequested = false;
  private previewProjectorOpen: boolean | null = null;
  private previewProjectorCount: number | null = null;
  private previewProjectorLastCheckedAt: string | null = null;
  private previewProjectorOpening: Promise<PreviewProjectorResult> | null = null;
  private lastPreviewProjectorRequestAt = 0;
  private currentSceneName: string | null = null;
  private activeHost: string | null = null;
  private lastError: string | null = null;
  private lastConnectedAt: string | null = null;
  private lastDisconnectedAt: string | null = null;
  private processState: ObsProcessState = "unknown";
  private processLastCheckedAt: string | null = null;
  private lastProcessCheckAt = 0;
  private lastProjectorCheckAt = 0;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly detectProjectors: () => Promise<number | null>;
  private readonly detectProcessAsync: () => Promise<ObsProcessState>;
  private readonly onLog: (event: AppLogEvent) => void;
  private readonly requestTimeoutMs: number;
  private readonly connectionTimeoutMs: number;
  private readonly healthCheckIntervalMs: number;
  private readonly reconnectDelaysMs: readonly number[];
  private readonly autoProjectorRetryDelaysMs: readonly number[];
  private processRefresh: Promise<ObsProcessState> | null = null;
  private projectorRefresh: Promise<boolean | null> | null = null;
  private lastDesktopProbeAt = 0;
  private lastDesktopProbe: ObsDesktopSnapshot | null = null;

  constructor(config?: ObsConfig, options: ObsWebSocketClientOptions = {}) {
    this.config = normalizeObsConfig(config ?? DEFAULT_OBS_CONFIG);
    this.detectProjectors = options.detectPreviewProjectors
      ?? (() => Promise.resolve(this.probeDesktopSnapshot().previewProjectorCount));
    this.detectProcessAsync = options.detectObsProcessStateAsync
      ?? (() => Promise.resolve(this.probeDesktopSnapshot().processState));
    this.onLog = options.onLog ?? (() => {});
    this.requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
    this.connectionTimeoutMs = Math.max(1, options.connectionTimeoutMs ?? CONNECTION_TIMEOUT_MS);
    this.healthCheckIntervalMs = Math.max(1, options.healthCheckIntervalMs ?? CONNECTION_HEALTH_INTERVAL_MS);
    this.reconnectDelaysMs = options.reconnectDelaysMs?.length
      ? options.reconnectDelaysMs.map((delay) => Math.max(0, delay))
      : RECONNECT_DELAYS_MS;
    this.autoProjectorRetryDelaysMs = options.autoProjectorRetryDelaysMs?.length
      ? options.autoProjectorRetryDelaysMs.map((delay) => Math.max(0, delay))
      : AUTO_PROJECTOR_RETRY_DELAYS_MS;
  }

  reconfigure(config: ObsConfig): void {
    // Invalidate and close the old socket before publishing the new config.
    // Delayed events from the previous socket are ignored by its generation.
    this.stop();
    this.config = normalizeObsConfig(config);
    this.activeHost = null;
    this.lastError = null;
    this.processState = "unknown";
    this.processLastCheckedAt = null;
    this.lastProcessCheckAt = 0;
    this.lastDesktopProbeAt = 0;
    this.lastDesktopProbe = null;
    this.reconnectAttempt = 0;
    this.start();
  }

  start(): void {
    this.stopped = false;
    if (!this.config.enabled) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (!this.connectionHealthTimer) {
      this.connectionHealthTimer = setInterval(
        () => void this.checkConnectionHealth(),
        this.healthCheckIntervalMs,
      );
      this.connectionHealthTimer.unref?.();
    }
    void this.connectInBackground();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.connectionHealthTimer) clearInterval(this.connectionHealthTimer);
    this.connectionHealthTimer = null;
    this.cancelConnecting?.(new Error("OBS connection stopped."));
    this.cancelConnecting = null;
    this.connecting = null;
    this.connectionGeneration += 1;
    this.rejectPending(new Error("OBS connection stopped."));
    const socket = this.socket;
    this.socket = null;
    this.clearLiveConnectionState();
    this.resetProjectorTracking();
    this.lastDesktopProbeAt = 0;
    this.lastDesktopProbe = null;
    if (socket) this.detachAndCloseSocket(socket);
  }

  status(): ObsStatus {
    return {
      enabled: this.config.enabled,
      connected: this.identified && this.socket?.readyState === WebSocket.OPEN,
      host: this.config.host,
      backupHost: this.config.backupHost ?? "",
      activeHost: this.activeHost,
      port: this.config.port,
      passwordSet: Boolean(this.config.password),
      scenes: this.config.scenes,
      sceneLabels: this.config.sceneLabels ?? {},
      previewProjector: this.config.previewProjector ?? DEFAULT_OBS_CONFIG.previewProjector!,
      previewProjectorOpen: this.previewProjectorOpen,
      previewProjectorCount: this.previewProjectorCount,
      previewProjectorLastCheckedAt: this.previewProjectorLastCheckedAt,
      currentSceneName: this.currentSceneName,
      lastError: this.lastError,
      lastConnectedAt: this.lastConnectedAt,
      lastDisconnectedAt: this.lastDisconnectedAt,
      reconnecting: Boolean(this.connecting || this.reconnectTimer),
      reconnectAttempt: this.reconnectAttempt,
      processState: this.processState,
      processLastCheckedAt: this.processLastCheckedAt,
    };
  }

  /**
   * Non-blocking process probe used by the periodic health endpoint.
   * Uses fast in-memory FFI with TTL cache.
   */
  async refreshProcessStateAsync(): Promise<ObsProcessState> {
    if (!this.config.enabled) {
      this.processState = "unknown";
      this.processLastCheckedAt = new Date().toISOString();
      return this.processState;
    }
    const currentHost = this.activeHost || this.config.host;
    if (!isLocalObsHost(currentHost)) {
      this.processState = this.identified ? "visible" : "unknown";
      this.processLastCheckedAt = new Date().toISOString();
      return this.processState;
    }
    if (this.processRefresh) return this.processRefresh;
    const now = Date.now();
    if (this.lastProcessCheckAt > 0 && now - this.lastProcessCheckAt < 3_000) {
      return this.processState;
    }

    const refresh = (async (): Promise<ObsProcessState> => {
      try {
        this.processState = await this.detectProcessAsync();
      } catch {
        this.processState = "unknown";
      }
      this.lastProcessCheckAt = Date.now();
      this.processLastCheckedAt = new Date().toISOString();
      return this.processState;
    })();
    this.processRefresh = refresh;
    try {
      return await refresh;
    } finally {
      if (this.processRefresh === refresh) this.processRefresh = null;
    }
  }

  async setScene(key: ObsSceneKey): Promise<{ sceneKey: ObsSceneKey; sceneName: string }> {
    if (!Object.prototype.hasOwnProperty.call(this.config.scenes, key)) throw new Error("Invalid OBS scene.");
    if (!this.config.enabled) throw new Error("OBS integration is disabled in the configuration.");

    try {
      const sceneName = this.config.scenes[key];
      await this.idempotentRequest("SetCurrentProgramScene", { sceneName });
      this.currentSceneName = sceneName;
      this.lastError = null;
      this.log("obs", "info", `Active scene set to ${sceneName}.`);
      return { sceneKey: key, sceneName };
    } catch (error) {
      this.lastError = asError(error).message;
      throw error;
    }
  }

  async testConnection(): Promise<ObsStatus> {
    if (!this.config.enabled) throw new Error("OBS integration is disabled in the configuration.");
    try {
      await this.connect();
      await this.request("GetVersion", {});
      this.lastError = null;
      return this.status();
    } catch (error) {
      this.lastError = asError(error).message;
      throw error;
    }
  }

  async provisionScoreboardSources(
    files: Array<{ inputName: string; filePath: string }>,
  ): Promise<{ sceneName: string; created: number; updated: number; sources: string[] }> {
    if (!this.config.enabled) throw new Error("OBS integration is disabled in the configuration.");
    await this.connect();

    const sceneResp = (await this.request("GetCurrentProgramScene", {})) as {
      currentProgramSceneName?: string;
      sceneName?: string;
    };
    const sceneName =
      sceneResp.currentProgramSceneName ||
      sceneResp.sceneName ||
      this.config.scenes.matchscore ||
      "Match score";

    const inputsResp = (await this.request("GetInputList", {})) as {
      inputs?: Array<{ inputName?: string }>;
    };
    const existingNames = new Set(
      (inputsResp.inputs ?? []).map((item) => item.inputName).filter((n): n is string => Boolean(n)),
    );

    let textKind = "text_gdiplus_v3";
    try {
      const kindResp = (await this.request("GetInputKindList", {})) as { inputKinds?: string[] };
      const kinds = new Set(kindResp.inputKinds ?? []);
      if (!kinds.has("text_gdiplus_v3") && kinds.has("text_gdiplus_v2")) {
        textKind = "text_gdiplus_v2";
      }
    } catch {
      // Fallback to text_gdiplus_v3 if GetInputKindList is unsupported
    }

    let created = 0;
    let updated = 0;
    for (const item of files) {
      const inputSettings = { read_from_file: true, file: item.filePath };
      if (existingNames.has(item.inputName)) {
        await this.request("SetInputSettings", {
          inputName: item.inputName,
          inputSettings,
          overlay: true,
        });
        updated += 1;
      } else {
        await this.request("CreateInput", {
          sceneName,
          inputName: item.inputName,
          inputKind: textKind,
          inputSettings,
          sceneItemEnabled: true,
        });
        created += 1;
      }
    }

    this.log("obs", "info", `OBS scoreboard sources provisioned in "${sceneName}" (${created} created, ${updated} updated).`);
    return {
      sceneName,
      created,
      updated,
      sources: files.map((f) => f.inputName),
    };
  }

  async openPreviewProjector(): Promise<PreviewProjectorResult> {
    if (!this.config.enabled) throw new Error("OBS integration is disabled in the configuration.");
    const projector = this.config.previewProjector ?? DEFAULT_OBS_CONFIG.previewProjector!;
    if (!projector.enabled) throw new Error("The OBS preview projector is disabled in the configuration.");
    if (this.previewProjectorOpening) {
      const result = await this.previewProjectorOpening;
      return { ...result, alreadyOpen: true };
    }

    const opening = this.openPreviewProjectorOnce(projector.monitorIndex);
    this.previewProjectorOpening = opening;
    try {
      return await opening;
    } finally {
      if (this.previewProjectorOpening === opening) this.previewProjectorOpening = null;
    }
  }

  /**
   * Refreshes the best available projector state. OBS WebSocket has no
   * projector-list/status request, so Windows window enumeration is the
   * authoritative check when it is available on local host.
   */
  async refreshPreviewProjectorState(): Promise<boolean | null> {
    const projector = this.config.previewProjector ?? DEFAULT_OBS_CONFIG.previewProjector!;
    if (!this.config.enabled || !projector.enabled) {
      this.resetProjectorTracking();
      return null;
    }

    const currentHost = this.activeHost || this.config.host;
    if (!isLocalObsHost(currentHost)) {
      if (this.previewProjectorRequested && this.identified) {
        this.previewProjectorOpen = true;
        this.previewProjectorLastCheckedAt = new Date().toISOString();
        return true;
      }
      this.previewProjectorOpen = null;
      this.previewProjectorLastCheckedAt = new Date().toISOString();
      return null;
    }

    if (this.projectorRefresh) return this.projectorRefresh;
    const now = Date.now();
    if (this.lastProjectorCheckAt > 0 && now - this.lastProjectorCheckAt < 3_000) {
      return this.previewProjectorOpen;
    }

    const refresh = (async (): Promise<boolean | null> => {
      let count: number | null;
      try {
        count = await this.detectProjectors();
      } catch (error) {
        this.lastProjectorCheckAt = Date.now();
        this.previewProjectorCount = null;
        this.previewProjectorLastCheckedAt = new Date().toISOString();
        this.previewProjectorOpen = null;
        this.lastError = `Projector check failed: ${asError(error).message}`;
        this.log("projector", "warning", this.lastError);
        return null;
      }
      this.lastProjectorCheckAt = Date.now();
      this.previewProjectorCount = count;
      this.previewProjectorLastCheckedAt = new Date().toISOString();
      if (count === null) {
        this.previewProjectorOpen = null;
        return null;
      }
      if (count > 0) {
        this.previewProjectorRequested = true;
        this.setDetectedProjectorState(true);
        return true;
      }

      if (this.previewProjectorOpening || Date.now() - this.lastPreviewProjectorRequestAt < 3_000) {
        this.previewProjectorOpen = null;
        return null;
      }
      this.previewProjectorRequested = false;
      this.setDetectedProjectorState(false);
      this.lastPreviewProjectorRequestAt = 0;
      return false;
    })();
    this.projectorRefresh = refresh;
    try {
      return await refresh;
    } finally {
      if (this.projectorRefresh === refresh) this.projectorRefresh = null;
    }
  }

  private probeDesktopSnapshot(): ObsDesktopSnapshot {
    const now = Date.now();
    if (this.lastDesktopProbe && now - this.lastDesktopProbeAt < 3_000) {
      return this.lastDesktopProbe;
    }
    const snapshot = inspectObsDesktopState();
    this.lastDesktopProbe = snapshot;
    this.lastDesktopProbeAt = Date.now();
    return snapshot;
  }


  private async connectInBackground(): Promise<void> {
    try {
      await this.connect();
    } catch {
      // A reconexão agendada mantém o erro disponível no estado de saúde.
    }
  }

  private async checkConnectionHealth(): Promise<void> {
    if (this.stopped || !this.config.enabled) return;
    if (this.connecting || this.reconnectTimer) return;
    if (!this.identified || this.socket?.readyState !== WebSocket.OPEN) {
      await this.connectInBackground();
      return;
    }
    try {
      await this.request("GetVersion", {});
      this.lastError = null;
    } catch (error) {
      // A timeout/send failure already invalidates the socket and schedules a
      // reconnect. Protocol-level rejections remain visible without causing
      // connection churn.
      this.lastError = asError(error).message;
    }
  }

  private getCandidateHosts(): string[] {
    const primary = this.config.host.trim();
    const backup = (this.config.backupHost ?? "").trim();
    if (backup && backup !== primary) {
      if (this.activeHost === backup) {
        return [backup, primary];
      }
      return [primary, backup];
    }
    return [primary];
  }

  private connect(): Promise<void> {
    if (this.stopped || !this.config.enabled) {
      return Promise.reject(new Error("OBS connection stopped."));
    }
    if (this.identified && this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.connecting) return this.connecting;

    const generation = ++this.connectionGeneration;
    let settled = false;
    let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    let resolveConnection!: () => void;
    let rejectConnection!: (reason: Error) => void;
    const connection = new Promise<void>((resolve, reject) => {
      resolveConnection = resolve;
      rejectConnection = reject;
    });
    this.connecting = connection;

    const clearHandshakeTimer = (): void => {
      if (handshakeTimer) clearTimeout(handshakeTimer);
      handshakeTimer = null;
    };
    const resolveOnce = (): void => {
      if (settled) return;
      settled = true;
      clearHandshakeTimer();
      resolveConnection();
    };
    const rejectOnce = (reason: Error): void => {
      if (settled) return;
      settled = true;
      clearHandshakeTimer();
      rejectConnection(reason);
    };
    this.cancelConnecting = rejectOnce;

    const clearConnecting = (): void => {
      if (this.connecting === connection) this.connecting = null;
      if (this.connectionGeneration === generation) this.cancelConnecting = null;
    };
    void connection.then(clearConnecting, clearConnecting);

    const candidateHosts = this.getCandidateHosts();

    const tryCandidate = (index: number): void => {
      if (settled) return;
      if (this.connectionGeneration !== generation || this.stopped) {
        rejectOnce(new Error("OBS connection stopped."));
        return;
      }
      const targetHost = candidateHosts[index];
      let activeSocket: WebSocket | null = null;

      const onCandidateFailed = (reason: Error): void => {
        if (settled || this.connectionGeneration !== generation) return;
        clearHandshakeTimer();
        if (activeSocket) {
          this.detachAndCloseSocket(activeSocket);
          if (this.socket === activeSocket) this.socket = null;
        }

        const hasNext = index + 1 < candidateHosts.length;
        if (hasNext) {
          const nextHost = candidateHosts[index + 1];
          this.log(
            "obs",
            "warning",
            `Could not connect to OBS at ${targetHost}: ${reason.message}. Trying backup host ${nextHost}...`,
          );
          tryCandidate(index + 1);
          return;
        }

        this.lastError = reason.message;
        this.clearLiveConnectionState();
        this.lastDisconnectedAt = new Date().toISOString();
        if (this.reconnectAttempt === 0) {
          this.log("obs", "error", `OBS connection failed: ${reason.message}`);
        }
        rejectOnce(reason);
        this.rejectPending(reason);
        this.scheduleReconnect();
      };

      let socket: WebSocket;
      try {
        socket = new WebSocket(obsWebSocketUrl(targetHost, this.config.port));
      } catch (error) {
        onCandidateFailed(asError(error));
        return;
      }

      activeSocket = socket;
      const isCurrent = (): boolean =>
        this.connectionGeneration === generation && this.socket === socket;

      this.socket = socket;
      this.clearLiveConnectionState();

      handshakeTimer = setTimeout(
        () => onCandidateFailed(new Error(`OBS WebSocket handshake timed out (${targetHost}).`)),
        this.connectionTimeoutMs,
      );
      handshakeTimer.unref?.();

      socket.onmessage = (event) => {
        if (!isCurrent()) return;
        let message: ObsMessage;
        try {
          message = JSON.parse(String(event.data)) as ObsMessage;
        } catch {
          onCandidateFailed(new Error("Invalid OBS WebSocket response."));
          return;
        }

        const data = message.d ?? {};
        if (message.op === 0) {
          const authentication = data.authentication;
          const identify: Record<string, unknown> = {
            rpcVersion: data.rpcVersion ?? 1,
          };
          if (authentication?.salt && authentication.challenge) {
            identify.authentication = obsAuthentication(
              this.config.password,
              authentication.salt,
              authentication.challenge,
            );
          }
          try {
            socket.send(JSON.stringify({ op: 1, d: identify }));
          } catch (error) {
            onCandidateFailed(asError(error));
          }
          return;
        }

        if (message.op === 2) {
          clearHandshakeTimer();
          this.identified = true;
          this.activeHost = targetHost;
          this.lastError = null;
          this.lastConnectedAt = new Date().toISOString();
          this.reconnectAttempt = 0;
          this.log("obs", "success", `OBS WebSocket connected (${targetHost}).`);
          void this.syncCurrentScene()
            .catch(() => {
              // A scene sync failure must not make the OBS connection unusable.
            })
            .finally(() => {
              if (!isCurrent() || !this.identified) {
                rejectOnce(new Error(this.lastError || "The OBS connection was replaced."));
                return;
              }
              resolveOnce();
              this.maybeOpenPreviewProjector();
            });
          return;
        }

        if (message.op === 5 && data.eventType === "ExitStarted") {
          this.resetProjectorTracking();
          this.currentSceneName = null;
          this.log("obs", "warning", "OBS is shutting down.");
          return;
        }

        if (message.op === 5 && data.eventType === "CurrentProgramSceneChanged") {
          this.currentSceneName = data.eventData?.sceneName ?? null;
          if (this.currentSceneName) this.log("obs", "info", `Active scene changed to ${this.currentSceneName}.`);
          return;
        }

        if (message.op === 7 && data.requestId) {
          const pending = this.pending.get(data.requestId);
          if (!pending) return;
          this.pending.delete(data.requestId);
          clearTimeout(pending.timer);
          if (data.requestStatus?.result === true) pending.resolve(data);
          else pending.reject(new Error(data.requestStatus?.comment || "OBS rejected the request."));
        }
      };

      socket.onerror = () => onCandidateFailed(new Error(`Could not connect to the OBS WebSocket at ${targetHost}.`));
      socket.onclose = () => {
        if (!isCurrent()) return;
        this.socket = null;
        const wasIdentified = this.identified;
        this.clearLiveConnectionState();
        this.lastDisconnectedAt = new Date().toISOString();
        this.previewProjectorOpening = null;
        if (wasIdentified) {
          if (!this.stopped) this.log("obs", "warning", `OBS WebSocket connection closed (${targetHost}).`);
          const reason = new Error(this.lastError || "The OBS connection was closed.");
          rejectOnce(reason);
          this.rejectPending(reason);
          this.scheduleReconnect();
        } else {
          onCandidateFailed(new Error(`Connection closed before handshake completed (${targetHost}).`));
        }
      };
    };

    tryCandidate(0);
    return connection;
  }

  private request(requestType: string, requestData: Record<string, unknown>): Promise<unknown> {
    const socket = this.socket;
    if (!socket || !this.identified || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("OBS is not connected."));
    }
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        const reason = new Error("OBS communication timed out.");
        reject(reason);
        this.disconnectUnresponsiveSocket(socket, reason);
      }, this.requestTimeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify({
          op: 6,
          d: { requestType, requestId, requestData },
        }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        const reason = asError(error);
        reject(reason);
        this.disconnectUnresponsiveSocket(socket, reason);
      }
    });
  }

  /**
   * Scene changes are safe to repeat. If an apparently healthy socket dies
   * while the command is in flight, reconnect once and replay the command so a
   * brief OBS WebSocket interruption is invisible to the operator.
   */
  private async idempotentRequest(
    requestType: string,
    requestData: Record<string, unknown>,
  ): Promise<unknown> {
    const configAtStart = this.config;
    const hadHealthySocket = this.identified && this.socket?.readyState === WebSocket.OPEN;
    try {
      await this.connect();
      return await this.request(requestType, requestData);
    } catch (error) {
      const transportWasLost = !this.identified || this.socket?.readyState !== WebSocket.OPEN;
      if (!hadHealthySocket || !transportWasLost || this.stopped || !this.config.enabled) throw error;

      // Let close/error callbacks settle, then bypass the normal backoff for
      // this one operator-initiated recovery attempt.
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      if (this.stopped || !this.config.enabled || this.config !== configAtStart) throw error;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      await this.connect();
      return this.request(requestType, requestData);
    }
  }

  private disconnectUnresponsiveSocket(socket: WebSocket, reason: Error): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.clearLiveConnectionState();
    this.lastError = reason.message;
    this.lastDisconnectedAt = new Date().toISOString();
    this.previewProjectorOpening = null;
    this.log("obs", "warning", `OBS connection became unresponsive: ${reason.message}`);
    this.rejectPending(reason);
    this.detachAndCloseSocket(socket);
    this.scheduleReconnect();
  }

  private async syncCurrentScene(): Promise<void> {
    const response = await this.request("GetCurrentProgramScene", {}) as {
      responseData?: { sceneName?: unknown; currentProgramSceneName?: unknown };
    };
    const sceneName = response.responseData?.sceneName ?? response.responseData?.currentProgramSceneName;
    if (typeof sceneName === "string") {
      this.currentSceneName = sceneName;
      this.log("obs", "info", `Active scene: ${sceneName}.`);
    }
    this.lastError = null;
  }

  private async requestPreviewProjector(monitorIndex: number): Promise<PreviewProjectorResult> {
    try {
      await this.connect();
      await this.request("OpenVideoMixProjector", {
        videoMixType: "OBS_WEBSOCKET_VIDEO_MIX_TYPE_PREVIEW",
        monitorIndex,
      });
      this.previewProjectorRequested = true;
      this.previewProjectorOpen = null;
      this.lastPreviewProjectorRequestAt = Date.now();
      this.autoProjectorAttempted = true;
      this.autoProjectorRetryAttempt = 0;
      this.lastError = null;
      this.log("projector", "info", "OBS accepted the preview projector request; checking the window.");
      return { monitorIndex, alreadyOpen: false };
    } catch (error) {
      this.previewProjectorRequested = false;
      this.previewProjectorOpen = null;
      this.lastPreviewProjectorRequestAt = 0;
      this.lastError = asError(error).message;
      this.log("projector", "error", `Preview projector request failed: ${this.lastError}`);
      throw error;
    }
  }

  private async openPreviewProjectorOnce(monitorIndex: number): Promise<PreviewProjectorResult> {
    await this.refreshPreviewProjectorState();
    if (this.previewProjectorOpen === true || (this.previewProjectorRequested && this.previewProjectorOpen === null)) {
      return { monitorIndex, alreadyOpen: true };
    }
    return this.requestPreviewProjector(monitorIndex);
  }

  private setDetectedProjectorState(state: boolean): void {
    const changed = this.previewProjectorOpen !== state;
    this.previewProjectorOpen = state;
    if (!changed) return;
    if (state) this.log("projector", "success", "Preview projector window confirmed by Windows.");
    else this.log("projector", "warning", "Preview projector window not detected.");
  }

  private log(category: AppLogEvent["category"], level: AppLogEvent["level"], message: string): void {
    try {
      this.onLog({ category, level, message });
    } catch {
      // Logging must never affect OBS control.
    }
  }

  private clearLiveConnectionState(): void {
    this.identified = false;
    this.previewProjectorOpen = null;
    this.previewProjectorCount = null;
    this.currentSceneName = null;
  }

  private resetProjectorTracking(): void {
    if (this.autoProjectorRetryTimer) clearTimeout(this.autoProjectorRetryTimer);
    this.autoProjectorRetryTimer = null;
    this.autoProjectorRetryAttempt = 0;
    this.autoProjectorAttempted = false;
    this.previewProjectorRequested = false;
    this.previewProjectorOpen = null;
    this.previewProjectorCount = null;
    this.previewProjectorLastCheckedAt = null;
    this.previewProjectorOpening = null;
    this.lastPreviewProjectorRequestAt = 0;
    this.lastProjectorCheckAt = 0;
  }

  private detachAndCloseSocket(socket: WebSocket): void {
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close();
    } catch {
      // The connection generation/state already protects the replacement socket.
    }
  }

  private rejectPending(error: Error): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.config.enabled || this.reconnectTimer) return;
    const delay = this.reconnectDelaysMs[
      Math.min(this.reconnectAttempt, this.reconnectDelaysMs.length - 1)
    ];
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectInBackground();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private maybeOpenPreviewProjector(): void {
    const projector = this.config.previewProjector;
    if (
      !projector?.enabled ||
      !projector.autoOpen ||
      this.autoProjectorAttempted ||
      this.autoProjectorRetryTimer
    ) return;
    this.autoProjectorAttempted = true;
    void this.openPreviewProjector()
      .then(() => {
        this.autoProjectorRetryAttempt = 0;
      })
      .catch((error) => {
        this.lastError = `Preview projector: ${asError(error).message}`;
        this.autoProjectorAttempted = false;
        this.scheduleAutoProjectorRetry();
      });
  }

  private scheduleAutoProjectorRetry(): void {
    if (
      this.stopped ||
      !this.identified ||
      this.autoProjectorRetryTimer ||
      this.autoProjectorRetryAttempt >= this.autoProjectorRetryDelaysMs.length
    ) return;
    const delay = this.autoProjectorRetryDelaysMs[this.autoProjectorRetryAttempt];
    this.autoProjectorRetryAttempt += 1;
    this.autoProjectorRetryTimer = setTimeout(() => {
      this.autoProjectorRetryTimer = null;
      this.maybeOpenPreviewProjector();
    }, delay);
    this.autoProjectorRetryTimer.unref?.();
  }
}
