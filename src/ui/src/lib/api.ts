import { clockPerfNow } from "./clock";
import { safeStorageRemove, safeStorageSet } from "./storage";
import type { ErrorWithCode, ObsRuntimeState, SnapshotPayload } from "./types";

export const SNAPSHOT_STORAGE_KEY = "mc_last_snapshot";
export const OBS_STORAGE_KEY = "mc_last_obs";
export const TOKEN_STORAGE_KEY = "mc_token";

export function isConnectivityError(error: unknown): boolean {
  const code = (error as ErrorWithCode | null)?.code;
  return code === "NETWORK_ERROR" || code === "TIMEOUT";
}

export function shouldAcceptSnapshot(
  currentVersion: number,
  snapshotFromCache: boolean,
  nextPayload: SnapshotPayload | null | undefined,
  force = false,
): boolean {
  const nextState = nextPayload?.state ?? null;
  if (!force && !snapshotFromCache && nextState && nextState.version < currentVersion) {
    return false;
  }
  return true;
}

export function persistSnapshotIfChanged(
  payload: SnapshotPayload,
  lastPersistedVersion: number | null,
  force = false,
): number | null {
  const nextState = payload.state ?? null;
  if (!nextState) {
    if (lastPersistedVersion !== null) {
      safeStorageRemove(SNAPSHOT_STORAGE_KEY);
    }
    return null;
  }
  if (force || nextState.version !== lastPersistedVersion) {
    if (safeStorageSet(SNAPSHOT_STORAGE_KEY, JSON.stringify(payload))) {
      return nextState.version;
    }
  }
  return lastPersistedVersion;
}

export function persistObsIfChanged(
  obs: ObsRuntimeState | null | undefined,
  lastSerialized: string | null,
): string | null {
  if (!obs) return lastSerialized;
  const serialized = JSON.stringify(obs);
  if (serialized === lastSerialized) return lastSerialized;
  return safeStorageSet(OBS_STORAGE_KEY, serialized) ? serialized : lastSerialized;
}

export interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
}

export interface ApiClientCallbacks {
  getToken: () => string | null;
  onUnauthorized: () => void;
  onOffline: () => void;
  onClockSample: (payload: { serverNowMs?: number }, startedAt: number, finishedAt: number) => void;
  translate: (key: string) => string;
}

export async function rawApiFetch(
  path: string,
  options: ApiRequestOptions,
  callbacks: Pick<ApiClientCallbacks, "getToken" | "onUnauthorized" | "onOffline" | "translate">,
): Promise<Response> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutMs = Number(options.timeoutMs) || 6_000;
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const headers: Record<string, string> = { ...(options.headers as Record<string, string> | undefined) };
  const token = callbacks.getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(path, { ...options, headers, signal: controller?.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      const timeoutError = new Error(callbacks.translate("api.timeout")) as ErrorWithCode;
      timeoutError.code = "TIMEOUT";
      callbacks.onOffline();
      throw timeoutError;
    }
    const networkError = new Error(callbacks.translate("notice.offline")) as ErrorWithCode;
    networkError.code = "NETWORK_ERROR";
    callbacks.onOffline();
    throw networkError;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }

  if (response.status === 401) {
    callbacks.onUnauthorized();
    const expiredError = new Error(callbacks.translate("api.expired")) as ErrorWithCode;
    expiredError.code = "SESSION_EXPIRED";
    throw expiredError;
  }
  return response;
}

export async function apiJson<T = Record<string, unknown>>(
  path: string,
  options: ApiRequestOptions,
  callbacks: ApiClientCallbacks,
): Promise<T & { resynced?: boolean; snapshot?: SnapshotPayload }> {
  const startedAt = clockPerfNow();
  const response = await rawApiFetch(path, options, callbacks);
  const finishedAt = clockPerfNow();
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!response.ok) {
    if (response.status === 409 && payload.snapshot) {
      const snapshot = payload.snapshot as SnapshotPayload;
      callbacks.onClockSample(snapshot, startedAt, finishedAt);
      return { snapshot, resynced: true } as T & { resynced: boolean; snapshot: SnapshotPayload };
    }
    throw new Error(typeof payload.error === "string" ? payload.error : callbacks.translate("api.generic"));
  }

  const clockSource = (payload.snapshot ?? payload) as { serverNowMs?: number };
  if (Number.isFinite(Number(clockSource?.serverNowMs))) {
    callbacks.onClockSample(clockSource, startedAt, finishedAt);
  }
  return payload as T & { resynced?: boolean; snapshot?: SnapshotPayload };
}
