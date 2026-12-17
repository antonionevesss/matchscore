import { useCallback, useEffect, useRef, useState } from "react";
import {
  OBS_STORAGE_KEY,
  SNAPSHOT_STORAGE_KEY,
  TOKEN_STORAGE_KEY,
  apiJson,
  isConnectivityError,
  persistObsIfChanged,
  persistSnapshotIfChanged,
  rawApiFetch,
  shouldAcceptSnapshot,
} from "../lib/api";
import { clockPerfNow, parseClockStartedAtMs, syncClockFromPayload } from "../lib/clock";
import { LANGUAGE_KEY, getPeriodLabel, translate } from "../lib/i18n";
import { safeParseJson, safeStorageGet, safeStorageRemove, safeStorageSet } from "../lib/storage";
import type {
  ClockSyncState,
  ConnectionState,
  ErrorWithCode,
  HealthPayload,
  Language,
  LogEntry,
  MatchdayAction,
  MatchPlay,
  MatchPlaySide,
  MatchPlayType,
  NoticeItem,
  NoticeTone,
  ObsRuntimeState,
  ObsSettingsPayload,
  PageId,
  SnapshotPayload,
  TailscaleStatus,
  UpdateCheckPayload,
} from "../lib/types";

function normalizePage(value: string): PageId {
  return value === "status" || value === "settings" ? value : "game";
}

function pageFromHash(): PageId {
  return normalizePage(window.location.hash.replace(/^#/, ""));
}

export function useMatchController() {
  const initialSnapshot = safeParseJson<SnapshotPayload>(safeStorageGet(SNAPSHOT_STORAGE_KEY));
  const initialObs = safeParseJson<ObsRuntimeState>(safeStorageGet(OBS_STORAGE_KEY));

  const [language, setLanguageState] = useState<Language>(() =>
    safeStorageGet(LANGUAGE_KEY) === "pt-PT" ? "pt-PT" : "en",
  );
  const [token, setToken] = useState<string | null>(() => safeStorageGet(TOKEN_STORAGE_KEY) || null);
  const [page, setPageState] = useState<PageId>(pageFromHash);
  const [snapshot, setSnapshot] = useState<SnapshotPayload | null>(initialSnapshot);
  const [setupAllowed, setSetupAllowed] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [busy, setBusy] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [showPendingBanner, setShowPendingBanner] = useState(false);
  const [obsBusy, setObsBusy] = useState(false);
  const [obsLaunchBusy, setObsLaunchBusy] = useState(false);
  const [obsTesting, setObsTesting] = useState(false);
  const [obsFocusing, setObsFocusing] = useState(false);
  const [pendingScene, setPendingScene] = useState<string | null>(null);
  const [obs, setObs] = useState<ObsRuntimeState | null>(initialObs);
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsBusy, setLogsBusy] = useState(false);
  const [plays, setPlays] = useState<MatchPlay[]>([]);
  const [playsBusy, setPlaysBusy] = useState(false);
  const [infoBusy, setInfoBusy] = useState(false);
  const [obsSettings, setObsSettings] = useState<ObsSettingsPayload | null>(null);
  const [obsSettingsLoading, setObsSettingsLoading] = useState(false);
  const [obsSettingsBusy, setObsSettingsBusy] = useState(false);
  const [tailscale, setTailscale] = useState<TailscaleStatus | null>(null);
  const [tailscaleBusy, setTailscaleBusy] = useState(false);
  const [connectedClients, setConnectedClients] = useState<number>(1);
  const [batteryLow, setBatteryLow] = useState<number | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckPayload | null>(null);
  const [notices, setNotices] = useState<NoticeItem[]>([]);

  // Mutable refs for high-frequency clock sync, SSE, and command queue
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;
  const pageRef = useRef<PageId>(page);
  pageRef.current = page;
  const languageRef = useRef<Language>(language);
  languageRef.current = language;
  const snapshotRef = useRef<SnapshotPayload | null>(snapshot);
  snapshotRef.current = snapshot;

  const snapshotFromCacheRef = useRef(Boolean(initialSnapshot));
  const lastPersistedVersionRef = useRef<number | null>(initialSnapshot?.state?.version ?? null);
  const lastPersistedObsRef = useRef<string | null>(
    initialObs ? safeStorageGet(OBS_STORAGE_KEY) : null,
  );
  const clockSyncRef = useRef<ClockSyncState | null>(null);
  const clockStartedAtMsRef = useRef<number>(parseClockStartedAtMs(initialSnapshot?.state));
  const lastSnapshotClientMsRef = useRef<number>(0);

  const pendingActionsRef = useRef<MatchdayAction[]>([]);
  const drainingRef = useRef(false);
  const pendingBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sourceRef = useRef<EventSource | null>(null);
  const offlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeCounterRef = useRef(0);
  const lastServerAtRef = useRef(0);
  const lastSseAtRef = useRef(0);
  const lastStateAtRef = useRef(0);
  const streamRefreshAtRef = useRef(0);
  const healthInFlightRef = useRef(false);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const logFiltersRef = useRef<{ query: string; category: string; level: string }>({
    query: "",
    category: "",
    level: "",
  });

  const t = useCallback(
    (key: string, values: Record<string, string | number> = {}) =>
      translate(languageRef.current, key, values),
    [],
  );

  const periodLabel = useCallback(
    (period: string) => getPeriodLabel(languageRef.current, period),
    [],
  );

  const setNotice = useCallback((tone: NoticeTone, text: string, undoable = false) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    const id = `notice-${++noticeCounterRef.current}`;
    setNotices([{ id, tone, text, undoable }]);
    noticeTimerRef.current = setTimeout(() => {
      setNotices((prev) => prev.filter((n) => n.id !== id));
    }, 4_500);
  }, []);

  const dismissNotice = useCallback((id: string) => {
    setNotices((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      try {
        void wakeLockRef.current.release();
      } catch {
        // ignore
      }
      wakeLockRef.current = null;
    }
  }, []);

  const requestWakeLock = useCallback(async () => {
    if ("wakeLock" in navigator && document.visibilityState === "visible") {
      try {
        if (!wakeLockRef.current) {
          wakeLockRef.current = await navigator.wakeLock.request("screen");
          wakeLockRef.current.addEventListener("release", () => {
            wakeLockRef.current = null;
          });
        }
      } catch {
        wakeLockRef.current = null;
      }
    }
  }, []);

  const syncPendingState = useCallback(() => {
    const count = pendingActionsRef.current.length;
    setPendingCount(count);
    setBusy(count > 0);
    if (count > 0) {
      if (!pendingBannerTimerRef.current) {
        pendingBannerTimerRef.current = setTimeout(() => {
          pendingBannerTimerRef.current = null;
          if (pendingActionsRef.current.length > 0) {
            setShowPendingBanner(true);
          }
        }, 600);
      }
    } else {
      if (pendingBannerTimerRef.current) {
        clearTimeout(pendingBannerTimerRef.current);
        pendingBannerTimerRef.current = null;
      }
      setShowPendingBanner(false);
    }
  }, []);

  const logout = useCallback(
    (quiet = false) => {
      tokenRef.current = null;
      setToken(null);
      setSnapshot(null);
      snapshotFromCacheRef.current = false;
      clockStartedAtMsRef.current = NaN;
      lastPersistedVersionRef.current = null;
      lastStateAtRef.current = 0;
      clockSyncRef.current = null;
      pendingActionsRef.current.length = 0;
      syncPendingState();
      setHealth(null);
      setLogs([]);
      setLogsTotal(0);
      setPlays([]);
      setObsSettings(null);
      setTailscale(null);
      safeStorageRemove(TOKEN_STORAGE_KEY);
      if (sourceRef.current) {
        sourceRef.current.close();
        sourceRef.current = null;
      }
      if (offlineTimerRef.current) {
        clearTimeout(offlineTimerRef.current);
        offlineTimerRef.current = null;
      }
      releaseWakeLock();
      if (!quiet) setNotice("info", t("notice.loggedOut"));
    },
    [releaseWakeLock, setNotice, syncPendingState, t],
  );

  const markServerOnline = useCallback(() => {
    lastServerAtRef.current = Date.now();
    setConnection("online");
    if (offlineTimerRef.current) {
      clearTimeout(offlineTimerRef.current);
      offlineTimerRef.current = null;
    }
  }, []);

  const markServerOffline = useCallback(() => {
    setConnection("offline");
  }, []);

  const apiCallbacks = useCallback(
    () => ({
      getToken: () => tokenRef.current,
      onUnauthorized: () => logout(true),
      onOffline: markServerOffline,
      onClockSample: (payload: { serverNowMs?: number }, startedAt: number, finishedAt: number) => {
        clockSyncRef.current = syncClockFromPayload(
          clockSyncRef.current,
          payload,
          startedAt,
          finishedAt,
        );
      },
      translate: (key: string) => translate(languageRef.current, key),
    }),
    [logout, markServerOffline],
  );

  const acceptSnapshot = useCallback(
    (
      payload: SnapshotPayload,
      requestStartedAt: number | null = null,
      requestFinishedAt: number | null = null,
      force = false,
    ): boolean => {
      const currentVersion = snapshotRef.current?.state?.version ?? 0;
      if (!shouldAcceptSnapshot(currentVersion, snapshotFromCacheRef.current, payload, force)) {
        return false;
      }
      clockSyncRef.current = syncClockFromPayload(
        clockSyncRef.current,
        payload,
        requestStartedAt,
        requestFinishedAt,
      );
      const nextState = payload.state ?? null;
      const prevState = snapshotRef.current?.state ?? null;
      const isDuplicateSnapshot =
        !force &&
        !snapshotFromCacheRef.current &&
        prevState !== null &&
        nextState !== null &&
        nextState.version === prevState.version &&
        nextState.clockRunning === prevState.clockRunning &&
        nextState.clockBaseSeconds === prevState.clockBaseSeconds &&
        nextState.clockStartedAt === prevState.clockStartedAt;

      if (isDuplicateSnapshot) {
        lastStateAtRef.current = Date.now();
        lastSnapshotClientMsRef.current = clockPerfNow();
        return true;
      }

      const nextSnapshot: SnapshotPayload = {
        state: nextState,
        clockSeconds: Number.isFinite(Number(payload.clockSeconds))
          ? Number(payload.clockSeconds)
          : undefined,
        clockMaxSeconds: Number.isFinite(Number(payload.clockMaxSeconds))
          ? Number(payload.clockMaxSeconds)
          : undefined,
      };
      snapshotRef.current = nextSnapshot;
      snapshotFromCacheRef.current = false;
      clockStartedAtMsRef.current = parseClockStartedAtMs(nextState);
      lastStateAtRef.current = Date.now();
      lastSnapshotClientMsRef.current = clockPerfNow();
      lastPersistedVersionRef.current = persistSnapshotIfChanged(
        payload,
        lastPersistedVersionRef.current,
        force,
      );
      setSnapshot(nextSnapshot);
      return true;
    },
    [],
  );

  const updateObsState = useCallback((nextObs: ObsRuntimeState | null | undefined) => {
    if (!nextObs) return;
    setObs(nextObs);
    lastPersistedObsRef.current = persistObsIfChanged(nextObs, lastPersistedObsRef.current);
  }, []);

  const refreshState = useCallback(async () => {
    try {
      const payload = await apiJson<SnapshotPayload>("/api/state", {}, apiCallbacks());
      markServerOnline();
      acceptSnapshot(payload, null, null, true);
      setSetupAllowed(Boolean(payload.setupAllowed));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code === "SESSION_EXPIRED" || isConnectivityError(err)) return;
      setNotice("error", err.message);
    }
  }, [acceptSnapshot, apiCallbacks, markServerOnline, setNotice]);

  const loadLogs = useCallback(async () => {
    const params = new URLSearchParams({ limit: "200" });
    const f = logFiltersRef.current;
    if (f.query) params.set("q", f.query);
    if (f.category) params.set("category", f.category);
    if (f.level) params.set("level", f.level);
    const payload = await apiJson<{ logs?: LogEntry[]; total?: number }>(
      `/api/logs?${params.toString()}`,
      {},
      apiCallbacks(),
    );
    const items = Array.isArray(payload.logs) ? payload.logs : [];
    setLogs(items);
    setLogsTotal(Number.isInteger(payload.total) ? (payload.total as number) : items.length);
  }, [apiCallbacks]);

  const refreshLogs = useCallback(async () => {
    if (logsBusy || !tokenRef.current) return;
    setLogsBusy(true);
    try {
      await loadLogs();
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      setLogsBusy(false);
    }
  }, [loadLogs, logsBusy, setNotice]);

  const refreshHealth = useCallback(
    async (force = false) => {
      if (healthInFlightRef.current) return;
      if (!force && document.hidden) return;
      healthInFlightRef.current = true;
      try {
        const data = await apiJson<HealthPayload>("/api/health", {}, apiCallbacks());
        markServerOnline();
        setHealth(data);
        if (data.obs) updateObsState(data.obs);
        if (tokenRef.current && pageRef.current === "status") {
          await loadLogs();
        }
      } catch {
        // optional
      } finally {
        healthInFlightRef.current = false;
      }
    },
    [apiCallbacks, loadLogs, markServerOnline, updateObsState],
  );

  const connectStream = useCallback(() => {
    if (sourceRef.current) sourceRef.current.close();
    if (offlineTimerRef.current) {
      clearTimeout(offlineTimerRef.current);
      offlineTimerRef.current = null;
    }
    if (!tokenRef.current) return;

    const source = new EventSource(`/api/stream?token=${encodeURIComponent(tokenRef.current)}`);
    sourceRef.current = source;
    setConnection("connecting");
    lastSseAtRef.current = Date.now();

    source.onopen = () => {
      lastSseAtRef.current = Date.now();
      markServerOnline();
      if (Date.now() - lastStateAtRef.current > 2_000) {
        void refreshState();
      }
    };

    source.onerror = () => {
      const eventAt = Date.now();
      if (eventAt - streamRefreshAtRef.current > 1_000) {
        streamRefreshAtRef.current = eventAt;
        void refreshState();
      }
      if (!offlineTimerRef.current) {
        offlineTimerRef.current = setTimeout(() => {
          offlineTimerRef.current = null;
          if (
            sourceRef.current === source &&
            source.readyState !== EventSource.OPEN &&
            lastServerAtRef.current <= eventAt
          ) {
            setConnection("offline");
          }
        }, 2_500);
      }
    };

    source.addEventListener("state", (event) => {
      lastSseAtRef.current = Date.now();
      try {
        const next = JSON.parse((event as MessageEvent).data) as SnapshotPayload;
        if (acceptSnapshot(next)) {
          markServerOnline();
        }
      } catch {
        // ignore malformed frame
      }
    });

    source.addEventListener("heartbeat", (event) => {
      lastSseAtRef.current = Date.now();
      markServerOnline();
      try {
        const hb = JSON.parse((event as MessageEvent).data) as { serverNowMs?: number };
        clockSyncRef.current = syncClockFromPayload(clockSyncRef.current, hb);
      } catch {
        // ignore
      }
    });

    source.addEventListener("plays", (event) => {
      lastSseAtRef.current = Date.now();
      try {
        const payload = JSON.parse((event as MessageEvent).data) as { plays?: MatchPlay[] };
        if (Array.isArray(payload.plays)) setPlays(payload.plays);
      } catch {
        // ignore
      }
    });

    source.addEventListener("clients", (event) => {
      lastSseAtRef.current = Date.now();
      try {
        const payload = JSON.parse((event as MessageEvent).data) as { count?: number };
        if (typeof payload.count === "number" && payload.count >= 0) {
          setConnectedClients(payload.count);
        }
      } catch {
        // ignore
      }
    });
  }, [acceptSnapshot, markServerOnline, refreshState]);

  const drainCommands = useCallback(async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    try {
      while (
        pendingActionsRef.current.length > 0 &&
        tokenRef.current &&
        snapshotRef.current?.state
      ) {
        const action = pendingActionsRef.current.shift()!;
        let completed = false;
        let conflictRetries = 0;

        while (!completed && tokenRef.current && snapshotRef.current?.state) {
          const currentState = snapshotRef.current.state;
          try {
            const result = await apiJson<SnapshotPayload>(
              "/api/command",
              {
                method: "POST",
                body: JSON.stringify({ baseVersion: currentState.version, action }),
              },
              apiCallbacks(),
            );
            if (result.resynced && result.snapshot) {
              acceptSnapshot(result.snapshot, null, null, true);
              if (conflictRetries === 0) {
                conflictRetries += 1;
                continue;
              }
              pendingActionsRef.current.length = 0;
              setNotice("info", t("notice.resynced"));
              break;
            }
            acceptSnapshot(result);
            if (action.type === "SCORE" && action.delta === 1) {
              setNotice("success", t("notice.goalAdded"), true);
            } else if (action.type === "SET_PERIOD") {
              setNotice("info", t("notice.periodChanged"), true);
            }
            completed = true;
          } catch (error) {
            pendingActionsRef.current.length = 0;
            const err = error as ErrorWithCode;
            if (err.code === "SESSION_EXPIRED") return;
            if (!isConnectivityError(err)) setNotice("error", err.message);
            break;
          }
        }
        if (!completed) break;
      }
    } finally {
      drainingRef.current = false;
      syncPendingState();
    }
  }, [acceptSnapshot, apiCallbacks, setNotice, syncPendingState, t]);

  const sendAction = useCallback(
    (action: MatchdayAction) => {
      if (!snapshotRef.current?.state || !tokenRef.current) return;
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        try {
          navigator.vibrate(15);
        } catch {
          // ignore
        }
      }
      pendingActionsRef.current.push(action);
      syncPendingState();
      void drainCommands();
    },
    [drainCommands, syncPendingState],
  );

  const refreshTailscale = useCallback(async () => {
    if (!tokenRef.current) return;
    try {
      const data = await apiJson<TailscaleStatus>("/api/tailscale", {}, apiCallbacks());
      setTailscale(data);
    } catch {
      // optional on status page
    }
  }, [apiCallbacks]);

  const toggleTailscaleFunnel = useCallback(
    async (enabled: boolean) => {
      if (tailscaleBusy || !tokenRef.current) return;
      setTailscaleBusy(true);
      try {
        const payload = await apiJson<{ tailscale?: TailscaleStatus }>(
          "/api/tailscale/funnel",
          { method: "POST", body: JSON.stringify({ enabled }) },
          apiCallbacks(),
        );
        if (payload.tailscale) {
          setTailscale(payload.tailscale);
          setNotice(
            "success",
            payload.tailscale.funnelActive
              ? t("tailscale.enabledNotice")
              : t("tailscale.disabledNotice"),
          );
        }
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      } finally {
        setTailscaleBusy(false);
      }
    },
    [apiCallbacks, setNotice, t, tailscaleBusy],
  );

  const loadObsSettings = useCallback(async () => {
    if (obsSettings || obsSettingsLoading || !tokenRef.current) return;
    setObsSettingsLoading(true);
    try {
      const payload = await apiJson<{ settings?: ObsSettingsPayload }>(
        "/api/obs/settings",
        {},
        apiCallbacks(),
      );
      setObsSettings(payload.settings ?? null);
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      setObsSettingsLoading(false);
    }
  }, [apiCallbacks, obsSettings, obsSettingsLoading, setNotice]);

  const startAuthenticatedSession = useCallback(async () => {
    await refreshState();
    if (!tokenRef.current) return;
    connectStream();
    void refreshHealth();
    void requestWakeLock();
    void apiJson<{ plays?: MatchPlay[] }>("/api/plays", {}, apiCallbacks())
      .then((p) => {
        if (Array.isArray(p.plays)) setPlays(p.plays);
      })
      .catch(() => {});
    void apiJson<TailscaleStatus>("/api/tailscale", {}, apiCallbacks())
      .then((ts) => {
        setTailscale(ts);
      })
      .catch(() => {});
    if (pageRef.current === "status") {
      void refreshLogs();
      void apiJson<UpdateCheckPayload>("/api/updates/check", {}, apiCallbacks())
        .then((u) => setUpdateInfo(u))
        .catch(() => {});
    }
    if (pageRef.current === "settings") void loadObsSettings();
  }, [apiCallbacks, connectStream, loadObsSettings, refreshHealth, refreshLogs, refreshState, requestWakeLock]);

  const tryLocalAutoLogin = useCallback(async () => {
    if (tokenRef.current) return false;
    try {
      const res = await fetch("/api/auth/local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => ({}))) as { token?: string };
      if (!body.token || tokenRef.current) return false;
      tokenRef.current = body.token;
      safeStorageSet(TOKEN_STORAGE_KEY, body.token);
      setToken(body.token);
      await startAuthenticatedSession();
      return true;
    } catch {
      return false;
    }
  }, [startAuthenticatedSession]);

  const login = useCallback(
    async (pin: string) => {
      try {
        const res = await fetch("/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin }),
        });
        const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
        if (!res.ok || !body.token) {
          throw new Error(body.error || t("login.invalidPin"));
        }
        tokenRef.current = body.token;
        safeStorageSet(TOKEN_STORAGE_KEY, body.token);
        setToken(body.token);
        setNotice("success", t("notice.loggedIn"));
        await startAuthenticatedSession();
      } catch (error) {
        setNotice("error", error instanceof Error ? error.message : t("login.invalidPin"));
      }
    },
    [setNotice, startAuthenticatedSession, t],
  );

  const setupMatch = useCallback(
    async (homeTeam: string, awayTeam: string) => {
      setBusy(true);
      try {
        const payload = await apiJson<SnapshotPayload>(
          "/api/setup",
          { method: "POST", body: JSON.stringify({ homeTeam, awayTeam }) },
          apiCallbacks(),
        );
        acceptSnapshot(payload, null, null, true);
        setNotice("success", t("setup.started"));
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      } finally {
        setBusy(false);
      }
    },
    [acceptSnapshot, apiCallbacks, setNotice, t],
  );

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
    safeStorageSet(LANGUAGE_KEY, next);
    document.documentElement.lang = next === "pt-PT" ? "pt-PT" : "en";
  }, []);

  const setPage = useCallback(
    (next: PageId, updateHash = true) => {
      if (updateHash && window.location.hash !== `#${next}`) {
        window.history.pushState(null, "", `#${next}`);
      }
      setPageState(next);
      if (next === "status") {
        void refreshLogs();
        void refreshTailscale();
        void apiJson<UpdateCheckPayload>("/api/updates/check", {}, apiCallbacks())
          .then((u) => setUpdateInfo(u))
          .catch(() => {});
      }
      if (next === "settings") void loadObsSettings();
    },
    [loadObsSettings, refreshLogs, refreshTailscale],
  );

  // Boot & lifecycle listeners
  useEffect(() => {
    document.documentElement.lang = language === "pt-PT" ? "pt-PT" : "en";
    if (token) {
      void startAuthenticatedSession();
    } else {
      void tryLocalAutoLogin().then((ok) => {
        if (!ok) void refreshHealth();
      });
    }

    let healthInterval: ReturnType<typeof setInterval> | null = null;
    const startHealthTimer = () => {
      if (healthInterval || document.hidden) return;
      healthInterval = setInterval(() => {
        if (!document.hidden) void refreshHealth();
      }, 5_000);
    };
    const stopHealthTimer = () => {
      if (healthInterval) {
        clearInterval(healthInterval);
        healthInterval = null;
      }
    };
    startHealthTimer();

    const watchdog = setInterval(() => {
      if (tokenRef.current && sourceRef.current && Date.now() - lastSseAtRef.current > 12_000) {
        connectStream();
      }
    }, 3_000);

    const pingTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetch("/api/ping", { cache: "no-store" }).catch(() => {});
      }
    }, 15_000);

    const onHashChange = () => setPage(pageFromHash(), false);
    const onOnline = () => {
      void refreshState();
      connectStream();
      if (tokenRef.current) void requestWakeLock();
    };
    const onOffline = () => setConnection("offline");
    const onVisibility = () => {
      if (document.hidden) {
        stopHealthTimer();
        return;
      }
      startHealthTimer();
      fetch("/api/ping", { cache: "no-store" }).catch(() => {});
      void refreshHealth();
      if (tokenRef.current) {
        void refreshState();
        if (
          !sourceRef.current ||
          sourceRef.current.readyState !== EventSource.OPEN ||
          Date.now() - lastSseAtRef.current > 6_000
        ) {
          connectStream();
        }
        void requestWakeLock();
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!tokenRef.current || !snapshotRef.current?.state || event.repeat) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName)
      ) {
        return;
      }
      if (event.key === " ") {
        event.preventDefault();
        sendAction(
          snapshotRef.current.state.clockRunning
            ? { type: "PAUSE_CLOCK" }
            : { type: "START_CLOCK" },
        );
      } else if (event.key === "1") {
        sendAction({ type: "SCORE", side: "home", delta: 1 });
      } else if (event.key === "2") {
        sendAction({ type: "SCORE", side: "away", delta: 1 });
      } else if (event.key.toLowerCase() === "u") {
        sendAction({ type: "UNDO" } as unknown as MatchdayAction);
      }
    };

    let batteryCleanup: (() => void) | null = null;
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        addEventListener: (type: string, fn: () => void) => void;
        removeEventListener: (type: string, fn: () => void) => void;
      }>;
    };
    if (typeof nav.getBattery === "function") {
      void nav
        .getBattery()
        .then((bat) => {
          const update = () => {
            const pct = Math.round(bat.level * 100);
            setBatteryLow(!bat.charging && pct <= 20 ? pct : null);
          };
          update();
          bat.addEventListener("levelchange", update);
          bat.addEventListener("chargingchange", update);
          batteryCleanup = () => {
            bat.removeEventListener("levelchange", update);
            bat.removeEventListener("chargingchange", update);
          };
        })
        .catch(() => {});
    }

    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("keydown", onKeyDown);

    return () => {
      stopHealthTimer();
      batteryCleanup?.();
      clearInterval(watchdog);
      clearInterval(pingTimer);
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("keydown", onKeyDown);
      if (sourceRef.current) sourceRef.current.close();
      if (pendingBannerTimerRef.current) {
        clearTimeout(pendingBannerTimerRef.current);
        pendingBannerTimerRef.current = null;
      }
      releaseWakeLock();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // OBS & Status operations
  const switchObsScene = useCallback(
    async (sceneKey: string) => {
      if (pendingScene || obsBusy || !obs?.enabled || !obs?.connected) return;
      setPendingScene(sceneKey);
      try {
        const payload = await apiJson<{ obs?: ObsRuntimeState; sceneName?: string }>(
          "/api/obs/scene",
          { method: "POST", body: JSON.stringify({ sceneKey }), timeoutMs: 3500 },
          apiCallbacks(),
        );
        updateObsState(payload.obs);
        setNotice("success", t("obs.sceneChanged", { scene: payload.sceneName ?? sceneKey }));
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") {
          const isTimeout = err.code === "TIMEOUT" || err.message.includes("timeout");
          setNotice("error", isTimeout ? t("obs.sceneTimeout") : err.message);
        }
        await refreshHealth();
      } finally {
        setPendingScene(null);
      }
    },
    [apiCallbacks, obs?.connected, obs?.enabled, obsBusy, pendingScene, refreshHealth, setNotice, t, updateObsState],
  );

  const launchObs = useCallback(async () => {
    if (obsBusy || !obs?.enabled) return;
    setObsBusy(true);
    setObsLaunchBusy(true);
    try {
      const payload = await apiJson<{
        obs?: ObsRuntimeState;
        processState?: string;
        alreadyRunning?: boolean;
      }>("/api/obs/launch", { method: "POST" }, apiCallbacks());
      updateObsState(payload.obs);
      const msg =
        payload.processState === "hidden"
          ? t("obs.launch.hidden")
          : payload.alreadyRunning
            ? t("obs.launch.alreadyRunning")
            : t("obs.launch.started");
      setNotice(
        payload.processState === "hidden" ? "error" : payload.alreadyRunning ? "info" : "success",
        msg,
      );
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message || t("obs.launch.failed"));
    } finally {
      await refreshHealth();
      setObsLaunchBusy(false);
      setObsBusy(false);
    }
  }, [apiCallbacks, obs?.enabled, obsBusy, refreshHealth, setNotice, t, updateObsState]);

  const retryObs = useCallback(async () => {
    if (obsBusy || obsTesting || !obs?.enabled) return;
    setObsBusy(true);
    setObsTesting(true);
    try {
      const payload = await apiJson<{ obs?: ObsRuntimeState }>(
        "/api/obs/retry",
        { method: "POST" },
        apiCallbacks(),
      );
      updateObsState(payload.obs);
      setNotice("success", t("obs.retry.success"));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      await refreshHealth();
      setObsTesting(false);
      setObsBusy(false);
    }
  }, [apiCallbacks, obs?.enabled, obsBusy, obsTesting, refreshHealth, setNotice, t, updateObsState]);

  const focusObs = useCallback(async () => {
    if (obsBusy || obsFocusing || !obs?.enabled) return;
    setObsBusy(true);
    setObsFocusing(true);
    try {
      const payload = await apiJson<{ obs?: ObsRuntimeState }>(
        "/api/obs/focus",
        { method: "POST" },
        apiCallbacks(),
      );
      updateObsState(payload.obs);
      setNotice("success", t("obs.focus"));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      await refreshHealth();
      setObsFocusing(false);
      setObsBusy(false);
    }
  }, [apiCallbacks, obs?.enabled, obsBusy, obsFocusing, refreshHealth, setNotice, t, updateObsState]);

  const previewObs = useCallback(async () => {
    if (obsBusy || !obs?.enabled || !obs?.connected) return;
    setObsBusy(true);
    let failed = false;
    try {
      const payload = await apiJson<{
        obs?: ObsRuntimeState;
        alreadyOpen?: boolean;
        monitorIndex?: number;
      }>("/api/obs/preview-projector", { method: "POST" }, apiCallbacks());
      updateObsState(payload.obs);
      const monitorIndex = Number(
        payload.monitorIndex ?? obs?.previewProjector?.monitorIndex ?? 1,
      );
      if (payload.alreadyOpen && Number.isInteger(monitorIndex) && monitorIndex >= 0) {
        setNotice("success", t("obs.preview.alreadyOpenNotice", { display: monitorIndex + 1 }));
      } else if (payload.alreadyOpen) {
        setNotice("success", t("obs.preview.windowAlreadyOpenNotice"));
      } else if (payload.obs?.previewProjectorOpen && monitorIndex >= 0) {
        setNotice("success", t("obs.preview.opened", { display: monitorIndex + 1 }));
      } else if (payload.obs?.previewProjectorOpen) {
        setNotice("success", t("obs.preview.windowOpened"));
      } else {
        setNotice("info", t("obs.preview.requestAccepted"));
      }
    } catch (error) {
      failed = true;
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      if (failed) await refreshHealth();
      setObsBusy(false);
    }
  }, [apiCallbacks, obs?.connected, obs?.enabled, obs?.previewProjector?.monitorIndex, obsBusy, refreshHealth, setNotice, t, updateObsState]);

  const refreshAll = useCallback(async () => {
    if (infoBusy || !tokenRef.current) return;
    setInfoBusy(true);
    try {
      const [statePayload, healthPayload, settingsPayload] = await Promise.all([
        apiJson<SnapshotPayload>("/api/state", {}, apiCallbacks()),
        apiJson<HealthPayload>("/api/health", {}, apiCallbacks()),
        apiJson<{ settings?: ObsSettingsPayload }>("/api/obs/settings", {}, apiCallbacks()),
      ]);
      markServerOnline();
      acceptSnapshot(statePayload, null, null, true);
      setSetupAllowed(Boolean(statePayload.setupAllowed));
      setHealth(healthPayload);
      if (healthPayload.obs) updateObsState(healthPayload.obs);
      if (settingsPayload.settings) setObsSettings(settingsPayload.settings);
      await loadLogs();
      void refreshTailscale();
      setNotice("success", t("info.refreshed"));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      setInfoBusy(false);
    }
  }, [acceptSnapshot, apiCallbacks, infoBusy, loadLogs, markServerOnline, refreshTailscale, setNotice, t, updateObsState]);

  const applyLogFilters = useCallback(
    (filters: { query: string; category: string; level: string }) => {
      logFiltersRef.current = filters;
      void refreshLogs();
    },
    [refreshLogs],
  );

  const exportLogs = useCallback(
    async (filters: { query: string; category: string; level: string }) => {
      if (logsBusy || !tokenRef.current) return;
      logFiltersRef.current = filters;
      setLogsBusy(true);
      try {
        const params = new URLSearchParams({ limit: "200" });
        if (filters.query) params.set("q", filters.query);
        if (filters.category) params.set("category", filters.category);
        if (filters.level) params.set("level", filters.level);
        const res = await rawApiFetch(`/api/logs/export?${params.toString()}`, {}, apiCallbacks());
        if (!res.ok) throw new Error(t("api.generic"));
        const blob = await res.blob();
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "matchday-events.log";
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(link.href);
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      } finally {
        setLogsBusy(false);
      }
    },
    [apiCallbacks, logsBusy, setNotice, t],
  );

  const saveObsSettings = useCallback(
    async (body: ObsSettingsPayload) => {
      if (obsSettingsBusy) return;
      setObsSettingsBusy(true);
      try {
        const payload = await apiJson<{
          settings?: ObsSettingsPayload;
          obs?: ObsRuntimeState;
        }>("/api/obs/settings", { method: "PUT", body: JSON.stringify(body) }, apiCallbacks());
        if (payload.settings) setObsSettings(payload.settings);
        if (payload.obs) updateObsState(payload.obs);
        setNotice("success", t("settings.saved"));
        await refreshHealth();
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      } finally {
        setObsSettingsBusy(false);
      }
    },
    [apiCallbacks, obsSettingsBusy, refreshHealth, setNotice, t, updateObsState],
  );

  const testObsConnection = useCallback(async () => {
    if (obsTesting) return;
    setObsTesting(true);
    try {
      const payload = await apiJson<{ obs?: ObsRuntimeState }>(
        "/api/obs/test",
        { method: "POST" },
        apiCallbacks(),
      );
      if (payload.obs) updateObsState(payload.obs);
      setNotice("success", t("settings.testSuccess"));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      await refreshHealth();
      setObsTesting(false);
    }
  }, [apiCallbacks, obsTesting, refreshHealth, setNotice, t, updateObsState]);

  const provisionObsSources = useCallback(async () => {
    if (obsBusy || !obs?.enabled || !obs?.connected) return;
    setObsBusy(true);
    try {
      const payload = await apiJson<{
        sceneName?: string;
        created?: number;
        updated?: number;
        obs?: ObsRuntimeState;
      }>("/api/obs/provision", { method: "POST" }, apiCallbacks());
      if (payload.obs) updateObsState(payload.obs);
      setNotice(
        "success",
        t("obs.provisionSuccess", {
          scene: payload.sceneName ?? "OBS",
          created: payload.created ?? 0,
          updated: payload.updated ?? 0,
        }),
      );
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      setObsBusy(false);
    }
  }, [apiCallbacks, obs?.connected, obs?.enabled, obsBusy, setNotice, t, updateObsState]);

  const downloadObsSceneTemplate = useCallback(async () => {
    if (!tokenRef.current) return;
    try {
      const res = await rawApiFetch("/api/obs/scene-template", {}, apiCallbacks());
      if (!res.ok) throw new Error(t("api.generic"));
      const blob = await res.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "matchday-obs-scenes.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(link.href);
      setNotice("success", t("obs.templateDownloaded"));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    }
  }, [apiCallbacks, setNotice, t]);

  const enableObsWebSocket = useCallback(async () => {
    if (obsBusy) return;
    setObsBusy(true);
    try {
      await apiJson("/api/obs/enable-websocket", { method: "POST" }, apiCallbacks());
      setNotice("success", t("obs.wsEnabledDisk"));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      setObsBusy(false);
    }
  }, [apiCallbacks, obsBusy, setNotice, t]);

  const exportDiagnostics = useCallback(async () => {
    if (!tokenRef.current) return;
    try {
      const res = await rawApiFetch("/api/diagnostics/export", {}, apiCallbacks());
      if (!res.ok) throw new Error(t("api.generic"));
      const blob = await res.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "matchday-diagnostics.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(link.href);
      setNotice("success", t("diagnostics.exported"));
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    }
  }, [apiCallbacks, setNotice, t]);

  const addPlay = useCallback(
    async (type: MatchPlayType, side: MatchPlaySide, note: string) => {
      if (!tokenRef.current) return;
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        try {
          navigator.vibrate(15);
        } catch {
          // ignore
        }
      }
      setPlaysBusy(true);
      try {
        const payload = await apiJson<{ plays?: MatchPlay[] }>(
          "/api/plays",
          { method: "POST", body: JSON.stringify({ type, side, note }) },
          apiCallbacks(),
        );
        if (Array.isArray(payload.plays)) setPlays(payload.plays);
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      } finally {
        setPlaysBusy(false);
      }
    },
    [apiCallbacks, setNotice],
  );

  const updatePlayNote = useCallback(
    async (id: number, note: string) => {
      if (!tokenRef.current) return;
      setPlaysBusy(true);
      try {
        const payload = await apiJson<{ plays?: MatchPlay[] }>(
          `/api/plays/${id}`,
          { method: "PATCH", body: JSON.stringify({ note }) },
          apiCallbacks(),
        );
        if (Array.isArray(payload.plays)) setPlays(payload.plays);
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      } finally {
        setPlaysBusy(false);
      }
    },
    [apiCallbacks, setNotice],
  );

  const deletePlay = useCallback(
    async (id: number) => {
      if (!tokenRef.current) return;
      setPlaysBusy(true);
      try {
        const payload = await apiJson<{ plays?: MatchPlay[] }>(
          `/api/plays/${id}`,
          { method: "DELETE" },
          apiCallbacks(),
        );
        if (Array.isArray(payload.plays)) setPlays(payload.plays);
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      } finally {
        setPlaysBusy(false);
      }
    },
    [apiCallbacks, setNotice],
  );

  const clearPlays = useCallback(async () => {
    if (!tokenRef.current) return;
    setPlaysBusy(true);
    try {
      await apiJson("/api/plays", { method: "DELETE" }, apiCallbacks());
      setPlays([]);
    } catch (error) {
      const err = error as ErrorWithCode;
      if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
    } finally {
      setPlaysBusy(false);
    }
  }, [apiCallbacks, setNotice]);

  const exportPlays = useCallback(
    async (format: "txt" | "csv") => {
      if (!tokenRef.current) return;
      try {
        const res = await rawApiFetch(`/api/plays/export?format=${format}`, {}, apiCallbacks());
        if (!res.ok) throw new Error(t("api.generic"));
        const blob = await res.blob();
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `matchday-plays.${format}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(link.href);
      } catch (error) {
        const err = error as ErrorWithCode;
        if (err.code !== "SESSION_EXPIRED") setNotice("error", err.message);
      }
    },
    [apiCallbacks, setNotice, t],
  );

  return {
    language,
    token,
    page,
    snapshot,
    setupAllowed,
    connection,
    busy,
    pendingCount,
    showPendingBanner,
    obsBusy,
    obsLaunchBusy,
    obsTesting,
    obsFocusing,
    pendingScene,
    obs,
    health,
    logs,
    logsTotal,
    logsBusy,
    plays,
    playsBusy,
    infoBusy,
    obsSettings,
    obsSettingsLoading,
    obsSettingsBusy,
    tailscale,
    tailscaleBusy,
    connectedClients,
    batteryLow,
    updateInfo,
    notices,
    clockSync: clockSyncRef.current,
    clockStartedAtMs: clockStartedAtMsRef.current,
    lastSnapshotClientMs: lastSnapshotClientMsRef.current,
    t,
    periodLabel,
    setLanguage,
    setPage,
    setNotice,
    dismissNotice,
    login,
    setupMatch,
    sendAction,
    switchObsScene,
    launchObs,
    retryObs,
    focusObs,
    previewObs,
    refreshAll,
    applyLogFilters,
    exportLogs,
    saveObsSettings,
    testObsConnection,
    provisionObsSources,
    downloadObsSceneTemplate,
    enableObsWebSocket,
    exportDiagnostics,
    addPlay,
    updatePlayNote,
    deletePlay,
    clearPlays,
    exportPlays,
    toggleTailscaleFunnel,
  };
}
