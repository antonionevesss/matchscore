import type { ClockSyncState, MatchdayPeriod, MatchdayState, SnapshotPayload } from "./types";

export const CLOCK_PLAYING_PERIODS = new Set<MatchdayPeriod>([
  "FIRST_HALF",
  "SECOND_HALF",
  "EXTRA_FIRST_HALF",
  "EXTRA_SECOND_HALF",
]);

export const REGULAR_PERIODS: readonly MatchdayPeriod[] = [
  "FIRST_HALF",
  "HALF_TIME",
  "SECOND_HALF",
  "FULL_TIME",
];

export const EXTRA_PERIODS: readonly MatchdayPeriod[] = [
  "EXTRA_FIRST_HALF",
  "EXTRA_HALF_TIME",
  "EXTRA_SECOND_HALF",
  "EXTRA_FULL_TIME",
];

export const PERIOD_LABEL_KEYS: Record<MatchdayPeriod, string> = {
  PRE_MATCH: "period.preMatch",
  FIRST_HALF: "period.firstHalf",
  HALF_TIME: "period.halfTime",
  SECOND_HALF: "period.secondHalf",
  EXTRA_FIRST_HALF: "period.extraFirstHalf",
  EXTRA_HALF_TIME: "period.extraHalfTime",
  EXTRA_SECOND_HALF: "period.extraSecondHalf",
  FULL_TIME: "period.fullTime",
  EXTRA_FULL_TIME: "period.extraFullTime",
};

export function clockPerfNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function parseClockStartedAtMs(state: MatchdayState | null | undefined): number {
  const parsed = state?.clockStartedAt ? Date.parse(state.clockStartedAt) : NaN;
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function syncClockFromPayload(
  currentSync: ClockSyncState | null,
  payload: { serverNowMs?: number } | null | undefined,
  requestStartedAt: number | null = null,
  requestFinishedAt: number | null = null,
  nowFn: () => number = clockPerfNow,
): ClockSyncState | null {
  const serverNowMs = Number(payload?.serverNowMs);
  if (!Number.isFinite(serverNowMs)) return currentSync;

  const hasRequestTiming =
    requestStartedAt !== null &&
    requestFinishedAt !== null &&
    Number.isFinite(requestStartedAt) &&
    Number.isFinite(requestFinishedAt);
  const clientPerfMs = hasRequestTiming ? (requestStartedAt + requestFinishedAt) / 2 : nowFn();

  // Eventos SSE transportam a hora do envio, mas não permitem medir o RTT.
  if (!hasRequestTiming) {
    return currentSync ?? { serverNowMs, clientPerfMs };
  }

  if (currentSync) {
    const estimatedAtSample = currentSync.serverNowMs + (clientPerfMs - currentSync.clientPerfMs);
    const delta = serverNowMs - estimatedAtSample;
    if (Math.abs(delta) > 1000) {
      return { serverNowMs, clientPerfMs };
    }
    return {
      serverNowMs: estimatedAtSample + delta * 0.5,
      clientPerfMs,
    };
  }
  return { serverNowMs, clientPerfMs };
}

export function estimatedServerNowMs(
  clockSync: ClockSyncState | null,
  nowFn: () => number = clockPerfNow,
): number {
  if (!clockSync) return Date.now();
  return clockSync.serverNowMs + (nowFn() - clockSync.clientPerfMs);
}

export function getClockMaxSeconds(snapshot: SnapshotPayload | null | undefined): number {
  const max = Number(snapshot?.clockMaxSeconds);
  return Number.isFinite(max) && max >= 0 ? Math.floor(max) : 0;
}

export function computeClockSeconds(
  snapshot: SnapshotPayload | null | undefined,
  clockSync: ClockSyncState | null,
  clockStartedAtMs: number,
  lastSnapshotClientMs: number,
  nowFn: () => number = clockPerfNow,
): number {
  const state = snapshot?.state;
  const serverClock = Number(snapshot?.clockSeconds);
  const maxSeconds = getClockMaxSeconds(snapshot);

  if (!state) {
    return Number.isFinite(serverClock) ? Math.max(0, Math.floor(serverClock)) : 0;
  }

  if (state.clockRunning) {
    const started = Number.isFinite(clockStartedAtMs) ? clockStartedAtMs : parseClockStartedAtMs(state);
    if (Number.isFinite(started)) {
      const elapsed = Math.max(0, Math.floor((estimatedServerNowMs(clockSync, nowFn) - started) / 1000));
      return Math.min(maxSeconds, Math.max(0, state.clockBaseSeconds + elapsed));
    }
    if (Number.isFinite(serverClock) && lastSnapshotClientMs > 0) {
      const extraElapsed = Math.max(0, Math.floor((nowFn() - lastSnapshotClientMs) / 1000));
      return Math.min(maxSeconds, Math.max(0, serverClock + extraElapsed));
    }
  }

  if (Number.isFinite(serverClock)) return Math.max(0, Math.floor(serverClock));
  return Math.min(maxSeconds, Math.max(0, state.clockBaseSeconds));
}

export function formatClock(total: number): string {
  const safe = Math.max(0, Math.floor(total));
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}
