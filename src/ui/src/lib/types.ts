import type { MatchdayAction, MatchdayPeriod, MatchdayState } from "../../../domain/matchday";
import type { MatchPlay, MatchPlaySide, MatchPlayType } from "../../../domain/plays";

export type {
  MatchdayAction,
  MatchdayPeriod,
  MatchdayState,
  MatchPlay,
  MatchPlaySide,
  MatchPlayType,
};

export type Language = "en" | "pt-PT";
export type PageId = "game" | "status" | "settings";
export type ConnectionState = "connecting" | "online" | "offline";
export type NoticeTone = "info" | "success" | "error";

export interface SnapshotPayload {
  state: MatchdayState | null;
  clockSeconds?: number;
  clockMaxSeconds?: number;
  serverNowMs?: number;
  setupAllowed?: boolean;
}

export interface ObsProjectorConfig {
  enabled: boolean;
  monitorIndex: number;
  autoOpen: boolean;
}

export interface ObsRuntimeState {
  enabled: boolean;
  host?: string;
  backupHost?: string;
  activeHost?: string | null;
  port?: number;
  passwordSet?: boolean;
  connected?: boolean;
  reconnecting?: boolean;
  currentSceneName?: string | null;
  scenes?: Record<string, string>;
  sceneLabels?: Record<string, string>;
  processState?: "visible" | "hidden" | "notDetected" | "unknown";
  processLastCheckedAt?: string | null;
  previewProjector?: ObsProjectorConfig;
  previewProjectorOpen?: boolean | null;
  previewProjectorLastCheckedAt?: string | null;
  lastError?: string | null;
}

export interface ObsSettingsPayload {
  enabled: boolean;
  host: string;
  backupHost: string;
  port: number;
  password?: string;
  passwordSet?: boolean;
  executablePath: string;
  scenes: Record<string, string>;
  sceneLabels: Record<string, string>;
  removeSceneKeys?: string[];
  removeSceneLabelKeys?: string[];
  previewProjector: ObsProjectorConfig;
}

export interface HealthPayload {
  status?: "ok" | "degraded";
  version?: string;
  checkedAt?: string;
  serverNowMs?: number;
  filesOk?: boolean;
  lastError?: string | null;
  lastWriteAt?: string | null;
  stateVersion?: number | null;
  obs?: ObsRuntimeState;
  connectedClients?: number;
}

export interface LogEntry {
  at: string;
  category: string;
  level: string;
  message: string;
}

export interface NoticeItem {
  id: string;
  tone: NoticeTone;
  text: string;
  undoable?: boolean;
}

export interface ClockSyncState {
  serverNowMs: number;
  clientPerfMs: number;
}

export interface TailscaleStatus {
  available: boolean;
  running: boolean;
  dnsName: string | null;
  tailnetUrl: string | null;
  funnelActive: boolean;
  funnelUrl: string | null;
  lanUrls?: string[];
  autoFunnel?: boolean;
  error: string | null;
}

export interface UpdateCheckPayload {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  downloadUrl: string | null;
}

export interface ErrorWithCode extends Error {
  code?: string;
}
