import { Minus, Plus } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { ObsScenesGrid } from "../components/ObsControls";
import { PlayLogger } from "../components/PlayLogger";
import {
  CLOCK_PLAYING_PERIODS,
  EXTRA_PERIODS,
  REGULAR_PERIODS,
  computeClockSeconds,
  formatClock,
  getClockMaxSeconds,
} from "../lib/clock";
import type {
  ClockSyncState,
  Language,
  MatchdayAction,
  MatchdayPeriod,
  MatchPlay,
  MatchPlaySide,
  MatchPlayType,
  ObsRuntimeState,
  SnapshotPayload,
} from "../lib/types";

interface LiveClockDisplayProps {
  snapshot: SnapshotPayload | null;
  clockSync: ClockSyncState | null;
  clockStartedAtMs: number;
  lastSnapshotClientMs: number;
  running: boolean;
}

function LiveClockDisplay({
  snapshot,
  clockSync,
  clockStartedAtMs,
  lastSnapshotClientMs,
  running,
}: LiveClockDisplayProps) {
  const [displayClock, setDisplayClock] = useState(() =>
    computeClockSeconds(snapshot, clockSync, clockStartedAtMs, lastSnapshotClientMs),
  );

  useEffect(() => {
    const updateNow = () => {
      setDisplayClock(
        computeClockSeconds(snapshot, clockSync, clockStartedAtMs, lastSnapshotClientMs),
      );
    };
    updateNow();

    if (!running) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      if (document.hidden) return;
      let delayMs = 250;
      if (Number.isFinite(clockStartedAtMs)) {
        const nowServer = clockSync
          ? clockSync.serverNowMs + (performance.now() - clockSync.clientPerfMs)
          : Date.now();
        const elapsedMs = Math.max(0, nowServer - clockStartedAtMs);
        delayMs = Math.max(20, 1000 - (elapsedMs % 1000) + 15);
      }
      timer = setTimeout(() => {
        updateNow();
        scheduleNext();
      }, delayMs);
    };

    const onVisibility = () => {
      if (timer) clearTimeout(timer);
      if (!document.hidden) {
        updateNow();
        scheduleNext();
      }
    };

    scheduleNext();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [snapshot, clockSync, clockStartedAtMs, lastSnapshotClientMs, running]);

  return (
    <div
      id="clock-value"
      className="tabular-nums text-[clamp(3rem,11vw,5.4rem)] leading-tight font-extrabold tracking-wide text-white"
    >
      {formatClock(displayClock)}
    </div>
  );
}

interface GamePageProps {
  snapshot: SnapshotPayload | null;
  clockSync: ClockSyncState | null;
  clockStartedAtMs: number;
  lastSnapshotClientMs: number;
  setupAllowed: boolean;
  busy: boolean;
  obs: ObsRuntimeState | null;
  obsBusy: boolean;
  pendingScene: string | null;
  plays: MatchPlay[];
  playsBusy: boolean;
  language: Language;
  t: (key: string, values?: Record<string, string | number>) => string;
  periodLabel: (period: MatchdayPeriod | string) => string;
  onSendAction: (action: MatchdayAction) => void;
  onSetupMatch: (homeTeam: string, awayTeam: string) => Promise<void>;
  onSwitchObsScene: (sceneKey: string) => void;
  onAddPlay: (type: MatchPlayType, side: MatchPlaySide, note: string) => Promise<void>;
  onUpdatePlayNote: (id: number, note: string) => Promise<void>;
  onDeletePlay: (id: number) => Promise<void>;
  onClearPlays: () => Promise<void>;
  onExportPlays: (format: "txt" | "csv") => Promise<void>;
  onCopiedPlays: () => void;
  onValidationError: (message: string) => void;
}

export function GamePage({
  snapshot,
  clockSync,
  clockStartedAtMs,
  lastSnapshotClientMs,
  setupAllowed,
  busy,
  obs,
  obsBusy,
  pendingScene,
  plays,
  playsBusy,
  language,
  t,
  periodLabel,
  onSendAction,
  onSetupMatch,
  onSwitchObsScene,
  onAddPlay,
  onUpdatePlayNote,
  onDeletePlay,
  onClearPlays,
  onExportPlays,
  onCopiedPlays,
  onValidationError,
}: GamePageProps) {
  const state = snapshot?.state ?? null;
  const [setupHome, setSetupHome] = useState("");
  const [setupAway, setSetupAway] = useState("");
  const [teamDraft, setTeamDraft] = useState<{ home: string; away: string } | null>(null);
  const [clockStep, setClockStep] = useState(1);
  const [overtimeManual, setOvertimeManual] = useState(false);
  const [lowerTab, setLowerTab] = useState<"clock" | "plays">("clock");

  // Dialog refs and local modal state
  const clockDialogRef = useRef<HTMLDialogElement | null>(null);
  const periodDialogRef = useRef<HTMLDialogElement | null>(null);
  const resetDialogRef = useRef<HTMLDialogElement | null>(null);
  const [clockMinutes, setClockMinutes] = useState("0");
  const [clockSecondsInput, setClockSecondsInput] = useState("00");
  const [pendingPeriod, setPendingPeriod] = useState<MatchdayPeriod | null>(null);

  // Clear local team draft when server state updates teams
  useEffect(() => {
    setTeamDraft(null);
  }, [state?.homeTeam, state?.awayTeam]);

  if (!state) {
    return (
      <main className="mx-auto grid max-w-[1440px] gap-4 px-4 py-4 pb-24 sm:px-6 md:pb-10 lg:px-8">
        {!setupAllowed ? (
          <div className="editorial-card p-8 text-center text-sm leading-relaxed text-[var(--dim)]">
            <p className="font-semibold text-white">{t("empty.message")}</p>
            <p className="mt-2">
              {t("empty.setupInstruction", {
                url: `http://localhost:${window.location.port || 8080}`,
              })}
            </p>
          </div>
        ) : (
          <form
            className="editorial-card p-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!setupHome.trim() || !setupAway.trim()) {
                onValidationError(t("validation.teams"));
                return;
              }
              void onSetupMatch(setupHome.trim(), setupAway.trim());
            }}
          >
            <div className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
              {t("setup.label")}
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1.5 text-xs text-[var(--dim)]">
                <span>{t("setup.home")}</span>
                <input
                  id="setup-home"
                  maxLength={48}
                  value={setupHome}
                  onChange={(e) => setSetupHome(e.target.value)}
                  className="min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-sm font-medium text-white outline-none focus:border-[var(--accent)]"
                />
              </label>
              <label className="grid gap-1.5 text-xs text-[var(--dim)]">
                <span>{t("setup.away")}</span>
                <input
                  id="setup-away"
                  maxLength={48}
                  value={setupAway}
                  onChange={(e) => setSetupAway(e.target.value)}
                  className="min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-sm font-medium text-white outline-none focus:border-[var(--accent)]"
                />
              </label>
            </div>
            <button
              id="setup-start"
              type="submit"
              disabled={busy}
              className="mt-4 min-h-13 w-full rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-contrast)] transition hover:bg-[var(--accent-deep)] disabled:opacity-50"
            >
              {t("setup.start")}
            </button>
          </form>
        )}

        <section className="editorial-card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
              {t("obs.title")}
            </div>
            <div className="text-right text-xs font-semibold text-[var(--accent-soft)]">
              {t("obs.sceneActive")}: {obs?.currentSceneName || t("info.noValue")}
            </div>
          </div>
          <ObsScenesGrid
            obs={obs}
            language={language}
            pendingScene={pendingScene}
            obsBusy={obsBusy}
            onSwitchScene={onSwitchObsScene}
          />
        </section>
      </main>
    );
  }

  const periodMax = getClockMaxSeconds(snapshot);
  const running = state.clockRunning;
  const atLimit = computeClockSeconds(snapshot, clockSync, clockStartedAtMs, lastSnapshotClientMs) >= periodMax;
  const toggleDisabled = busy || (!running && (!CLOCK_PLAYING_PERIODS.has(state.period) || atLimit));
  const overtimeActive = EXTRA_PERIODS.includes(state.period);
  const overtimeVisible = overtimeManual || overtimeActive;
  const activeDraft = teamDraft ?? { home: state.homeTeam, away: state.awayTeam };

  function handleSaveTeams(event: FormEvent) {
    event.preventDefault();
    const home = activeDraft.home.trim();
    const away = activeDraft.away.trim();
    if (!home || !away) {
      onValidationError(t("validation.teams"));
      return;
    }
    onSendAction({ type: "SET_TEAMS", homeTeam: home, awayTeam: away });
  }

  function openClockModal() {
    const currentClock = computeClockSeconds(snapshot, clockSync, clockStartedAtMs, lastSnapshotClientMs);
    setClockMinutes(String(Math.floor(currentClock / 60)));
    setClockSecondsInput(String(currentClock % 60).padStart(2, "0"));
    clockDialogRef.current?.showModal();
  }

  function submitClockModal(event?: FormEvent) {
    event?.preventDefault();
    const min = Number(clockMinutes);
    const sec = Number(clockSecondsInput);
    if (!Number.isInteger(min) || min < 0 || !Number.isInteger(sec) || sec < 0 || sec > 59) {
      onValidationError(t("validation.clock"));
      return;
    }
    const total = Math.min(periodMax, min * 60 + sec);
    clockDialogRef.current?.close();
    onSendAction({ type: "SET_CLOCK", seconds: total });
  }

  function requestPeriodChange(nextPeriod: MatchdayPeriod) {
    if (busy || nextPeriod === state?.period) return;
    setPendingPeriod(nextPeriod);
    periodDialogRef.current?.showModal();
  }

  return (
    <main className="mx-auto grid max-w-[1440px] gap-4 px-4 py-4 pb-24 sm:px-6 md:pb-10 lg:px-8">
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-[minmax(220px,0.85fr)_minmax(380px,1.45fr)_minmax(260px,0.95fr)]">
        {/* Teams Card */}
        <section className="editorial-card flex items-center p-4">
          <form onSubmit={handleSaveTeams} className="grid w-full gap-2.5">
            <label className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 focus-within:border-[var(--accent)]">
              <span className="font-editorial block text-[10px] font-bold tracking-[0.12em] text-[var(--dim)]">
                {t("teams.home")}
              </span>
              <input
                id="team-home-input"
                maxLength={48}
                autoComplete="off"
                aria-label={t("teams.homeAria")}
                value={activeDraft.home}
                onChange={(e) => setTeamDraft({ home: e.target.value, away: activeDraft.away })}
                className="mt-0.5 w-full bg-transparent text-center text-sm font-bold uppercase tracking-wide text-white outline-none"
              />
            </label>

            <label className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 focus-within:border-[var(--accent)]">
              <span className="font-editorial block text-[10px] font-bold tracking-[0.12em] text-[var(--dim)]">
                {t("teams.away")}
              </span>
              <input
                id="team-away-input"
                maxLength={48}
                autoComplete="off"
                aria-label={t("teams.awayAria")}
                value={activeDraft.away}
                onChange={(e) => setTeamDraft({ home: activeDraft.home, away: e.target.value })}
                className="mt-0.5 w-full bg-transparent text-center text-sm font-bold uppercase tracking-wide text-white outline-none"
              />
            </label>

            <button
              id="teams-save"
              type="submit"
              disabled={busy}
              className="min-h-10.5 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-contrast)] transition hover:bg-[var(--accent-deep)] disabled:opacity-50"
            >
              {t("teams.save")}
            </button>
          </form>
        </section>

        {/* Scoreboard Card */}
        <section className="editorial-card flex items-center p-4 sm:p-5 md:order-first md:col-span-2 lg:order-none lg:col-span-1">
          <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-4">
            {(["home", "away"] as const).map((side, idx) => {
              const score = side === "home" ? state.homeScore : state.awayScore;
              const teamName = side === "home" ? state.homeTeam : state.awayTeam;
              const sideLabel = t(side === "home" ? "side.home" : "side.away");
              return (
                <Fragment key={side}>
                  {idx === 1 ? (
                    <span className="text-2xl font-bold text-[var(--dim)]">—</span>
                  ) : null}
                  <div className="flex flex-col items-center gap-2.5">
                    <span className="font-editorial max-w-full truncate rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 py-0.5 text-[11px] font-bold text-[var(--accent)]">
                      {teamName}
                    </span>
                    <strong
                      key={`${side}-${score}`}
                      className="score-pop tabular-nums text-[clamp(3.4rem,13vw,6.2rem)] leading-none font-extrabold tracking-tight text-white"
                    >
                      {score}
                    </strong>
                    <div className="flex w-full gap-2">
                      <button
                        id={`${side}-minus`}
                        type="button"
                        disabled={score === 0}
                        aria-label={t("score.remove", { side: sideLabel })}
                        onClick={() => onSendAction({ type: "SCORE", side, delta: -1 })}
                        className="flex min-h-14 flex-1 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)] text-white transition hover:bg-[var(--surface-3)] active:scale-95 disabled:opacity-35"
                      >
                        <Minus className="h-5 w-5" />
                      </button>
                      <button
                        id={`${side}-plus`}
                        type="button"
                        aria-label={t("score.mark", { side: sideLabel })}
                        onClick={() => onSendAction({ type: "SCORE", side, delta: 1 })}
                        className="flex min-h-14 flex-1 items-center justify-center rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/15 text-[var(--accent-soft)] transition hover:bg-[var(--accent)]/25 active:scale-95"
                      >
                        <Plus className="h-5 w-5" />
                      </button>
                    </div>
                  </div>
                </Fragment>
              );
            })}
          </div>
        </section>

        {/* Match Clock Card */}
        <section
          className={`editorial-card flex flex-col justify-center p-4 text-center transition ${
            running ? "border-emerald-500/45" : ""
          }`}
        >
          {running ? (
            <div className="mb-1 flex justify-center">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-editorial text-[10px] font-bold tracking-[0.14em] text-emerald-300">
                <span className="live-dot h-1.5 w-1.5 rounded-full bg-emerald-400" />
                {t("clock.live")}
              </span>
            </div>
          ) : null}

          <LiveClockDisplay
            snapshot={snapshot}
            clockSync={clockSync}
            clockStartedAtMs={clockStartedAtMs}
            lastSnapshotClientMs={lastSnapshotClientMs}
            running={running}
          />
          <small className="text-[11px] tracking-wider text-[var(--dim)]">
            {t("clock.max", { time: formatClock(periodMax), period: periodLabel(state.period) })}
          </small>

          <div className="mt-3.5 flex gap-2">
            <button
              id="clock-toggle"
              type="button"
              disabled={toggleDisabled}
              onClick={() => onSendAction(running ? { type: "PAUSE_CLOCK" } : { type: "START_CLOCK" })}
              className={`inline-flex min-h-12 flex-1 items-center justify-center rounded-xl px-4 text-sm font-bold transition disabled:opacity-45 ${
                running
                  ? "bg-[var(--danger)] text-white hover:brightness-110"
                  : "bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-deep)]"
              }`}
            >
              {running ? t("clock.pause") : t("clock.start")}
            </button>
            <button
              id="clock-set"
              type="button"
              onClick={openClockModal}
              className="inline-flex min-h-12 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 text-xs font-bold text-white transition hover:bg-[var(--surface-3)]"
            >
              {t("clock.set")}
            </button>
          </div>

          <div className="mt-2.5 grid grid-cols-[1.35fr_0.8fr_0.8fr] gap-2">
            <select
              id="clock-step"
              aria-label={t("clock.adjust")}
              disabled={periodMax === 0}
              value={clockStep}
              onChange={(e) => setClockStep(Number(e.target.value) || 1)}
              className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-xs text-white outline-none disabled:opacity-50"
            >
              <option value={1}>{t("clock.second1")}</option>
              <option value={5}>{t("clock.second5")}</option>
              <option value={10}>{t("clock.second10")}</option>
              <option value={30}>{t("clock.second30")}</option>
            </select>
            <button
              id="clock-minus-step"
              type="button"
              disabled={periodMax === 0}
              onClick={() => onSendAction({ type: "ADJUST_CLOCK", deltaSeconds: -clockStep })}
              className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-sm font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-45"
            >
              −
            </button>
            <button
              id="clock-plus-step"
              type="button"
              disabled={periodMax === 0}
              onClick={() => onSendAction({ type: "ADJUST_CLOCK", deltaSeconds: clockStep })}
              className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-sm font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-45"
            >
              +
            </button>
          </div>
        </section>
      </div>

      {/* Lower Section Tab Switcher */}
      <div className="flex justify-center sm:justify-start">
        <div
          role="tablist"
          className="inline-grid grid-cols-2 gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={lowerTab === "clock"}
            onClick={() => setLowerTab("clock")}
            className={`min-h-9 rounded-full px-4 text-xs font-bold transition ${
              lowerTab === "clock"
                ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "text-[var(--dim)] hover:text-white"
            }`}
          >
            {t("game.tab.clock")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={lowerTab === "plays"}
            onClick={() => setLowerTab("plays")}
            className={`min-h-9 rounded-full px-4 text-xs font-bold transition ${
              lowerTab === "plays"
                ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "text-[var(--dim)] hover:text-white"
            }`}
          >
            {t("game.tab.plays")}
            {plays.length > 0 ? ` (${plays.length})` : ""}
          </button>
        </div>
      </div>

      {lowerTab === "plays" ? (
        <PlayLogger
          plays={plays}
          homeTeam={state.homeTeam}
          awayTeam={state.awayTeam}
          homeScore={state.homeScore}
          awayScore={state.awayScore}
          period={state.period}
          busy={playsBusy}
          t={t}
          periodLabel={periodLabel}
          onAddPlay={onAddPlay}
          onUpdatePlayNote={onUpdatePlayNote}
          onDeletePlay={onDeletePlay}
          onClearPlays={onClearPlays}
          onExportPlays={onExportPlays}
          onCopied={onCopiedPlays}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <section className="editorial-card p-4">
            <div className={`grid gap-4 ${overtimeVisible ? "md:grid-cols-2" : ""}`}>
              <div>
                <h4 className="font-editorial mb-2.5 text-[11px] font-bold tracking-[0.14em] text-[var(--dim)]">
                  {t("period.regular")}
                </h4>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {REGULAR_PERIODS.map((period) => (
                    <button
                      key={period}
                      type="button"
                      onClick={() => requestPeriodChange(period)}
                      className={`min-h-12 rounded-xl border px-2 text-xs font-bold transition ${
                        state.period === period
                          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                          : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--dim)] hover:text-white"
                      }`}
                    >
                      {periodLabel(period)}
                    </button>
                  ))}
                </div>
              </div>

              {overtimeVisible ? (
                <div className="border-t border-[var(--border)] pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4">
                  <h4 className="font-editorial mb-2.5 text-[11px] font-bold tracking-[0.14em] text-[var(--dim)]">
                    {t("period.overtime")}
                  </h4>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {EXTRA_PERIODS.map((period) => (
                      <button
                        key={period}
                        type="button"
                        onClick={() => requestPeriodChange(period)}
                        className={`min-h-12 rounded-xl border px-2 text-xs font-bold transition ${
                          state.period === period
                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                            : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--dim)] hover:text-white"
                        }`}
                      >
                        {periodLabel(period)}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          <section className="editorial-card grid grid-cols-1 items-center gap-2.5 p-4 sm:grid-cols-2">
            <button
              id="toggle-overtime"
              type="button"
              disabled={overtimeActive}
              onClick={() => setOvertimeManual((v) => !v)}
              className={`min-h-12 rounded-xl border px-4 text-xs font-bold transition disabled:opacity-50 ${
                overtimeVisible
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                  : "border-[var(--border)] bg-[var(--surface-2)] text-white hover:bg-[var(--surface-3)]"
              }`}
            >
              {overtimeVisible
                ? overtimeActive
                  ? t("period.overtimeActive")
                  : t("period.hideOvertime")
                : t("period.enableOvertime")}
            </button>

            <button
              id="reset"
              type="button"
              onClick={() => resetDialogRef.current?.showModal()}
              className="inline-flex min-h-12 items-center justify-center rounded-xl bg-[var(--danger)] px-4 text-xs font-bold text-white transition hover:brightness-110"
            >
              {t("action.reset")}
            </button>
          </section>
        </div>
      )}

      {/* Quick OBS Card */}
      <section className="editorial-card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
            {t("obs.title")}
          </div>
          <strong className="text-xs text-[var(--accent-soft)]">
            {t("obs.sceneActive")}: {obs?.currentSceneName || t("info.noValue")}
          </strong>
        </div>
        <ObsScenesGrid
          obs={obs}
          language={language}
          pendingScene={pendingScene}
          obsBusy={obsBusy}
          onSwitchScene={onSwitchObsScene}
        />
      </section>

      {/* Clock Correction Dialog */}
      <dialog ref={clockDialogRef}>
        <form onSubmit={submitClockModal} className="p-5">
          <h3 className="font-display text-2xl text-white">{t("clock.dialog.title")}</h3>
          <p className="mt-1 text-xs text-[var(--dim)]">{t("clock.dialog.description")}</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <label className="grid gap-1 text-xs text-[var(--dim)]">
              <span>{t("clock.minutes")}</span>
              <input
                type="number"
                min={0}
                max={Math.floor(periodMax / 60)}
                required
                value={clockMinutes}
                onChange={(e) => setClockMinutes(e.target.value)}
                className="min-h-11 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 text-base font-bold text-white outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="grid gap-1 text-xs text-[var(--dim)]">
              <span>{t("clock.seconds")}</span>
              <input
                type="number"
                min={0}
                max={59}
                required
                value={clockSecondsInput}
                onChange={(e) => setClockSecondsInput(e.target.value)}
                className="min-h-11 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 text-base font-bold text-white outline-none focus:border-[var(--accent)]"
              />
            </label>
          </div>
          <div className="mt-5 flex gap-2.5">
            <button
              type="button"
              onClick={() => clockDialogRef.current?.close()}
              className="min-h-11 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] text-xs font-bold text-white"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              className="min-h-11 flex-1 rounded-xl bg-[var(--accent)] text-xs font-bold text-[var(--accent-contrast)]"
            >
              {t("clock.set")}
            </button>
          </div>
        </form>
      </dialog>

      {/* Period Confirmation Dialog */}
      <dialog ref={periodDialogRef} onClose={() => setPendingPeriod(null)}>
        <div className="p-5">
          <h3 className="font-display text-2xl text-white">{t("period.changeTitle")}</h3>
          <p className="mt-1 text-xs text-[var(--dim)]">{t("period.changeDescription")}</p>
          <p className="mt-3 rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-200">
            {pendingPeriod ? t("period.confirmation", { period: periodLabel(pendingPeriod) }) : ""}
          </p>
          <div className="mt-5 flex gap-2.5">
            <button
              type="button"
              onClick={() => {
                setPendingPeriod(null);
                periodDialogRef.current?.close();
              }}
              className="min-h-11 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] text-xs font-bold text-white"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={() => {
                const target = pendingPeriod;
                setPendingPeriod(null);
                periodDialogRef.current?.close();
                if (target) onSendAction({ type: "SET_PERIOD", period: target });
              }}
              className="min-h-11 flex-1 rounded-xl bg-[var(--accent)] text-xs font-bold text-[var(--accent-contrast)]"
            >
              {t("common.confirm")}
            </button>
          </div>
        </div>
      </dialog>

      {/* Reset Confirmation Dialog */}
      <dialog ref={resetDialogRef}>
        <div className="p-5">
          <h3 className="font-display text-2xl text-white">{t("reset.title")}</h3>
          <p className="mt-1 text-xs text-[var(--dim)]">{t("reset.description")}</p>
          <p className="mt-3 rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-200">
            {t("reset.confirmation", { home: state.homeTeam, away: state.awayTeam })}
          </p>
          <div className="mt-5 flex gap-2.5">
            <button
              type="button"
              onClick={() => resetDialogRef.current?.close()}
              className="min-h-11 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] text-xs font-bold text-white"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={() => {
                resetDialogRef.current?.close();
                setOvertimeManual(false);
                onSendAction({ type: "RESET" });
              }}
              className="min-h-11 flex-1 rounded-xl bg-[var(--danger)] text-xs font-bold text-white"
            >
              {t("reset.confirm")}
            </button>
          </div>
        </div>
      </dialog>
    </main>
  );
}
