import { memo, useState, type FormEvent } from "react";
import { formatClock } from "../lib/clock";
import type { MatchdayPeriod, MatchPlay, MatchPlaySide, MatchPlayType } from "../lib/types";

const QUICK_PLAY_TYPES: readonly MatchPlayType[] = [
  "SAVE",
  "TACKLE",
  "ATTACK",
  "SHOT",
  "GOAL",
  "FOUL",
  "CARD",
  "SUB",
];

interface PlayLoggerProps {
  plays: MatchPlay[];
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  period: MatchdayPeriod;
  busy: boolean;
  t: (key: string, values?: Record<string, string | number>) => string;
  periodLabel: (period: MatchdayPeriod | string) => string;
  onAddPlay: (type: MatchPlayType, side: MatchPlaySide, note: string) => Promise<void>;
  onUpdatePlayNote: (id: number, note: string) => Promise<void>;
  onDeletePlay: (id: number) => Promise<void>;
  onClearPlays: () => Promise<void>;
  onExportPlays: (format: "txt" | "csv") => Promise<void>;
  onCopied: () => void;
}

export const PlayLogger = memo(function PlayLogger({
  plays,
  homeTeam,
  awayTeam,
  homeScore,
  awayScore,
  period,
  busy,
  t,
  periodLabel,
  onAddPlay,
  onUpdatePlayNote,
  onDeletePlay,
  onClearPlays,
  onExportPlays,
  onCopied,
}: PlayLoggerProps) {
  const [note, setNote] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingNote, setEditingNote] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  async function handleQuickTap(type: MatchPlayType) {
    const currentNote = note.trim();
    setNote("");
    await onAddPlay(type, "home", currentNote);
  }

  async function handleNoteSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = note.trim();
    if (!trimmed) return;
    setNote("");
    await onAddPlay("NOTE", "home", trimmed);
  }

  async function handleCopyAll() {
    if (plays.length === 0) return;
    const chronological = [...plays].reverse();
    const text = chronological
      .map(
        (p) =>
          `${formatClock(p.clockSeconds)} | ${periodLabel(p.period)} | ${t(`plays.type.${p.type}`)}${p.note ? ` | ${p.note}` : ""}`,
      )
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      onCopied();
    } catch {
      // fallback not required in modern browsers
    }
  }

  async function handleCopySummary() {
    const chronological = [...plays].reverse();
    const header = `${homeTeam} ${homeScore} - ${awayScore} ${awayTeam} (${periodLabel(period)})`;
    const lines = chronological.map(
      (p) =>
        `• ${formatClock(p.clockSeconds)} — ${t(`plays.type.${p.type}`)}${p.note ? ` (${p.note})` : ""} [${periodLabel(p.period)}]`,
    );
    const body = lines.length > 0 ? `${header}\n\n${t("plays.summaryHeader")}:\n${lines.join("\n")}` : header;
    try {
      await navigator.clipboard.writeText(body);
      onCopied();
    } catch {
      // ignore
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(320px,0.95fr)_minmax(420px,1.25fr)]">
      {/* Left: 1-tap Tagging Pad */}
      <section className="editorial-card flex flex-col gap-3 p-4">

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
          {QUICK_PLAY_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              disabled={busy}
              onClick={() => void handleQuickTap(type)}
              className={`min-h-12 rounded-xl border px-3 text-xs font-bold transition active:scale-95 disabled:opacity-50 ${
                type === "GOAL"
                  ? "border-[var(--accent)]/45 bg-[var(--accent)]/15 text-[var(--accent-soft)] hover:bg-[var(--accent)]/25"
                  : type === "CARD" || type === "FOUL"
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-white hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)]"
              }`}
            >
              {t(`plays.type.${type}`)}
            </button>
          ))}
        </div>

        <form onSubmit={handleNoteSubmit} className="flex gap-2">
          <input
            type="text"
            maxLength={120}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("plays.notePlaceholder")}
            className="min-h-10 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs text-white outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={busy || !note.trim()}
            className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-xs font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-45"
          >
            {t("plays.addNote")}
          </button>
        </form>
      </section>

      {/* Right: Timestamped Feed + Export */}
      <section className="editorial-card flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
            {t("game.tab.plays")} ({plays.length})
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopySummary()}
              className="min-h-8 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent)]/15 px-2.5 text-[11px] font-bold text-[var(--accent-soft)] transition hover:bg-[var(--accent)]/25"
            >
              {t("plays.summary")}
            </button>
            <button
              type="button"
              disabled={plays.length === 0}
              onClick={() => void handleCopyAll()}
              className="min-h-8 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-[11px] font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-40"
            >
              {t("plays.copy")}
            </button>
            <button
              type="button"
              disabled={plays.length === 0}
              onClick={() => void onExportPlays("txt")}
              className="min-h-8 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-[11px] font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-40"
            >
              TXT
            </button>
            <button
              type="button"
              disabled={plays.length === 0}
              onClick={() => void onExportPlays("csv")}
              className="min-h-8 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-[11px] font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-40"
            >
              CSV
            </button>
            {confirmClear ? (
              <button
                type="button"
                onClick={() => {
                  setConfirmClear(false);
                  void onClearPlays();
                }}
                onMouseLeave={() => setConfirmClear(false)}
                className="min-h-8 rounded-lg bg-[var(--danger)] px-2.5 text-[11px] font-bold text-white"
              >
                {t("common.confirm")}
              </button>
            ) : (
              <button
                type="button"
                disabled={plays.length === 0}
                onClick={() => setConfirmClear(true)}
                className="min-h-8 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-[11px] font-bold text-red-300 transition hover:bg-red-500/15 disabled:opacity-40"
              >
                {t("plays.clear")}
              </button>
            )}
          </div>
        </div>

        {plays.length === 0 ? (
          <div className="rounded-xl border border-[var(--border)] p-6 text-center text-xs text-[var(--dim)]">
            {t("plays.empty")}
          </div>
        ) : (
          <div className="max-h-72 overflow-auto rounded-xl border border-[var(--border)]">
            {plays.map((play) => {
              const isEditing = editingId === play.id;
              return (
                <div
                  key={play.id}
                  className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-3 py-2 text-xs last:border-b-0 odd:bg-white/[0.015]"
                >
                  <span className="tabular-nums font-bold text-[var(--accent)]">
                    {formatClock(play.clockSeconds)}
                  </span>
                  <span className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--dim)]">
                    {periodLabel(play.period)}
                  </span>
                  <span className="font-bold text-white">{t(`plays.type.${play.type}`)}</span>

                  {isEditing ? (
                    <form
                      className="flex min-w-0 flex-1 items-center gap-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        setEditingId(null);
                        void onUpdatePlayNote(play.id, editingNote);
                      }}
                    >
                      <input
                        type="text"
                        maxLength={120}
                        autoFocus
                        value={editingNote}
                        onChange={(e) => setEditingNote(e.target.value)}
                        className="min-h-7 min-w-0 flex-1 rounded border border-[var(--accent)] bg-[var(--surface-2)] px-2 text-xs text-white outline-none"
                      />
                      <button
                        type="submit"
                        className="min-h-7 rounded bg-[var(--accent)] px-2 text-[10px] font-bold text-[var(--accent-contrast)]"
                      >
                        OK
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      title={t("plays.editHint")}
                      onClick={() => {
                        setEditingId(play.id);
                        setEditingNote(play.note);
                      }}
                      className="min-w-0 flex-1 truncate text-left text-[11px] text-white/80 hover:text-white"
                    >
                      {play.note || "—"}
                    </button>
                  )}

                  <button
                    type="button"
                    aria-label={t("plays.delete")}
                    onClick={() => void onDeletePlay(play.id)}
                    className="rounded px-1.5 py-0.5 text-xs text-[var(--dim)] transition hover:bg-red-500/20 hover:text-red-300"
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
});
