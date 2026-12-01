import { AlertTriangle, CheckCircle2, Info, RotateCcw, X } from "lucide-react";
import type { NoticeItem } from "../lib/types";

interface NoticeStackProps {
  notices: NoticeItem[];
  t: (key: string, values?: Record<string, string | number>) => string;
  onDismiss: (id: string) => void;
  onUndo?: () => void;
}

export function NoticeStack({ notices, t, onDismiss, onUndo }: NoticeStackProps) {
  if (notices.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed right-3 bottom-20 left-3 z-50 flex flex-col gap-2 md:right-5 md:bottom-5 md:left-auto md:w-96"
      aria-label={t("notice.region")}
      aria-live="polite"
    >
      {notices.map((notice) => {
        const isError = notice.tone === "error";
        const isSuccess = notice.tone === "success";
        const borderTone = isError
          ? "border-red-500/40 bg-[#1c1212]/95"
          : isSuccess
            ? "border-emerald-500/35 bg-[#121c16]/95"
            : "border-[var(--accent)]/40 bg-[#191712]/95";
        const iconTone = isError
          ? "text-red-400"
          : isSuccess
            ? "text-emerald-400"
            : "text-[var(--accent)]";

        return (
          <div
            key={notice.id}
            role={isError ? "alert" : "status"}
            className={`pointer-events-auto flex items-start gap-3 rounded-xl border px-3.5 py-3 shadow-2xl backdrop-blur-md transition-all ${borderTone}`}
          >
            <span className={`mt-0.5 shrink-0 ${iconTone}`} aria-hidden="true">
              {isError ? (
                <AlertTriangle className="h-4 w-4" />
              ) : isSuccess ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <Info className="h-4 w-4" />
              )}
            </span>

            <div className="min-w-0 flex-1">
              <div className="font-editorial text-[11px] font-bold tracking-wider text-[var(--dim)]">
                {t(`notice.title.${notice.tone}`)}
              </div>
              <div className="mt-0.5 text-xs leading-snug text-white">{notice.text}</div>
              {notice.undoable && onUndo ? (
                <button
                  type="button"
                  onClick={() => {
                    onUndo();
                    onDismiss(notice.id);
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/15 px-3 py-1 text-[11px] font-semibold text-[var(--accent-soft)] transition hover:bg-[var(--accent)]/25"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t("common.undo")}
                </button>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => onDismiss(notice.id)}
              aria-label={t("notice.dismiss")}
              className="rounded-lg p-1 text-[var(--dim)] transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
