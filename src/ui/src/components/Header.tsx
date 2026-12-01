import { Activity, Gamepad2, Globe, Settings, Wifi, WifiOff } from "lucide-react";
import type { ConnectionState, Language, PageId } from "../lib/types";

interface HeaderProps {
  page: PageId;
  language: Language;
  connection: ConnectionState;
  t: (key: string) => string;
  onSelectPage: (page: PageId) => void;
  onChangeLanguage: (language: Language) => void;
}

const NAV_ITEMS: Array<{ id: PageId; labelKey: string; Icon: typeof Gamepad2 }> = [
  { id: "game", labelKey: "nav.game", Icon: Gamepad2 },
  { id: "status", labelKey: "nav.status", Icon: Activity },
  { id: "settings", labelKey: "nav.settings", Icon: Settings },
];

export function Header({
  page,
  language,
  connection,
  t,
  onSelectPage,
  onChangeLanguage,
}: HeaderProps) {
  return (
    <header className="frosted-bar sticky top-0 z-30 border-b">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-3.5 py-2.5 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--accent)]/40 bg-[var(--surface-2)] font-display text-sm text-[var(--accent)]">
            MC
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-editorial text-[10px] font-bold tracking-[0.16em] text-[var(--accent)]">
                Live Scoreboard
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  connection === "online"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : connection === "offline"
                      ? "bg-red-500/15 text-red-300"
                      : "bg-amber-500/15 text-amber-300"
                }`}
              >
                {connection === "offline" ? (
                  <WifiOff className="h-2.5 w-2.5" />
                ) : (
                  <Wifi className="h-2.5 w-2.5" />
                )}
                {connection === "online"
                  ? t("info.ready")
                  : connection === "offline"
                    ? t("info.offline")
                    : t("info.reconnecting")}
              </span>
            </div>
            <h1 className="font-display truncate text-xl leading-none text-white md:text-2xl">
              MATCHDAY CONTROL
            </h1>
          </div>
        </div>

        <nav className="hidden items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 md:flex" aria-label={t("nav.label")}>
          {NAV_ITEMS.map(({ id, labelKey, Icon }) => {
            const active = page === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectPage(id)}
                aria-current={active ? "page" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "text-[var(--dim)] hover:text-white"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t(labelKey)}
              </button>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5">
          <Globe className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
          <select
            id="language-select"
            aria-label={t("language.label")}
            value={language}
            onChange={(e) => onChangeLanguage(e.target.value as Language)}
            className="bg-transparent text-xs font-medium text-white outline-none"
          >
            <option value="en" className="bg-[#171717] text-white">
              EN
            </option>
            <option value="pt-PT" className="bg-[#171717] text-white">
              PT
            </option>
          </select>
        </div>
      </div>
    </header>
  );
}
