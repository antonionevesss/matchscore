import { Copy, Globe, QrCode, Users, Wifi, WifiOff } from "lucide-react";
import type { ConnectionState, Language, PageId, TailscaleStatus } from "../lib/types";
import { pickBestMobileUrl } from "./MobileQrModal";

interface HeaderProps {
  page: PageId;
  language: Language;
  connection: ConnectionState;
  connectedClients: number;
  tailscale: TailscaleStatus | null;
  t: (key: string, values?: Record<string, string | number>) => string;
  onSelectPage: (page: PageId) => void;
  onChangeLanguage: (language: Language) => void;
  onCopyTailscaleLink: () => void;
  onOpenQrModal: () => void;
}

const NAV_ITEMS: Array<{ id: PageId; labelKey: string }> = [
  { id: "game", labelKey: "nav.game" },
  { id: "status", labelKey: "nav.status" },
  { id: "settings", labelKey: "nav.settings" },
];

export function Header({
  page,
  language,
  connection,
  connectedClients,
  tailscale,
  t,
  onSelectPage,
  onChangeLanguage,
  onCopyTailscaleLink,
  onOpenQrModal,
}: HeaderProps) {
  const funnelHost =
    tailscale?.funnelActive && tailscale.funnelUrl
      ? (tailscale.dnsName || tailscale.funnelUrl).replace(/^https?:\/\//, "").replace(/\/+$/, "")
      : null;
  const mobileTarget = pickBestMobileUrl(tailscale);
  return (
    <header className="frosted-bar sticky top-0 z-30 border-b">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--accent)]/40 bg-[var(--surface-2)] font-display text-sm text-[var(--accent)]">
            MC
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-editorial text-[10px] font-bold tracking-[0.16em] text-[var(--accent)]">
                Live Scoreboard
              </span>
              {connection !== "online" ? (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    connection === "offline"
                      ? "bg-red-500/15 text-red-300"
                      : "bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {connection === "offline" ? (
                    <WifiOff className="h-2.5 w-2.5" />
                  ) : (
                    <Wifi className="h-2.5 w-2.5" />
                  )}
                  {connection === "offline" ? t("info.offline") : t("info.reconnecting")}
                </span>
              ) : null}
            </div>
            <h1 className="font-display truncate text-xl leading-none text-white md:text-2xl">
              MATCHDAY CONTROL
            </h1>
          </div>
        </div>

        <nav className="hidden items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 md:flex" aria-label={t("nav.label")}>
          {NAV_ITEMS.map(({ id, labelKey }) => {
            const active = page === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectPage(id)}
                aria-current={active ? "page" : undefined}
                className={`inline-flex items-center justify-center rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "text-[var(--dim)] hover:text-white"
                }`}
              >
                {t(labelKey)}
              </button>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-2">
          {connectedClients > 1 ? (
            <span
              title={t("header.clientsConnected", { count: connectedClients })}
              className="hidden items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--dim)] sm:inline-flex"
            >
              <Users className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
              <span>{connectedClients}</span>
            </span>
          ) : null}

          {funnelHost && tailscale?.funnelUrl ? (
            <button
              type="button"
              onClick={onCopyTailscaleLink}
              title={tailscale.funnelUrl}
              aria-label={`${t("tailscale.copyLink")}: ${tailscale.funnelUrl}`}
              className="inline-flex max-w-[140px] items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 sm:max-w-[210px]"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
              <span className="truncate">{funnelHost}</span>
              <Copy className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
            </button>
          ) : null}

          {mobileTarget.url ? (
            <button
              type="button"
              onClick={onOpenQrModal}
              title={t("mobile.qrTitle")}
              aria-label={t("mobile.qrTitle")}
              className="inline-flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--accent)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--surface-2)]"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}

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
      </div>
    </header>
  );
}
