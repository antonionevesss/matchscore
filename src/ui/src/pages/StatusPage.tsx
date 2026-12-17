import { CheckCircle2, Copy, Download, Filter, Globe, QrCode, RefreshCw, AlertTriangle } from "lucide-react";
import { useState } from "react";
import { pickBestMobileUrl } from "../components/MobileQrModal";
import { ObsScenesGrid, ObsUtilityButtons } from "../components/ObsControls";
import { formatDateTime } from "../lib/i18n";
import type {
  ConnectionState,
  HealthPayload,
  Language,
  LogEntry,
  ObsRuntimeState,
  TailscaleStatus,
  UpdateCheckPayload,
} from "../lib/types";

interface StatusPageProps {
  connection: ConnectionState;
  health: HealthPayload | null;
  obs: ObsRuntimeState | null;
  logs: LogEntry[];
  logsTotal: number;
  infoBusy: boolean;
  logsBusy: boolean;
  obsBusy: boolean;
  obsLaunchBusy: boolean;
  obsTesting: boolean;
  obsFocusing: boolean;
  pendingScene: string | null;
  language: Language;
  t: (key: string, values?: Record<string, string | number>) => string;
  onRefreshAll: () => void;
  onApplyLogFilters: (filters: { query: string; category: string; level: string }) => void;
  onExportLogs: (filters: { query: string; category: string; level: string }) => void;
  onSwitchScene: (key: string) => void;
  onLaunchObs: () => void;
  onRetryObs: () => void;
  onFocusObs: () => void;
  onPreviewObs: () => void;
  tailscale: TailscaleStatus | null;
  tailscaleBusy: boolean;
  updateInfo: UpdateCheckPayload | null;
  onToggleFunnel: (enabled: boolean) => void;
  onCopiedFunnelUrl: () => void;
  onOpenQrModal: () => void;
  onExportDiagnostics: () => void;
}

export function StatusPage({
  connection,
  health,
  obs,
  logs,
  logsTotal,
  infoBusy,
  logsBusy,
  obsBusy,
  obsLaunchBusy,
  obsTesting,
  obsFocusing,
  pendingScene,
  language,
  t,
  onRefreshAll,
  onApplyLogFilters,
  onExportLogs,
  onSwitchScene,
  onLaunchObs,
  onRetryObs,
  onFocusObs,
  onPreviewObs,
  tailscale,
  tailscaleBusy,
  updateInfo,
  onToggleFunnel,
  onCopiedFunnelUrl,
  onOpenQrModal,
  onExportDiagnostics,
}: StatusPageProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [level, setLevel] = useState("");

  const serverOnline = connection === "online";
  const obsData = obs ?? ({} as ObsRuntimeState);
  const processState = obsData.processState ?? "unknown";
  const monitorIndex = Number(obsData.previewProjector?.monitorIndex ?? 1);
  const projectorTarget =
    Number.isInteger(monitorIndex) && monitorIndex >= 0
      ? t("info.display", { display: monitorIndex + 1 })
      : t("info.windowed");

  const healthValue = !serverOnline
    ? t("info.offline")
    : health?.status === "degraded"
      ? t("info.degraded")
      : health?.status === "ok"
        ? t("info.ready")
        : t("info.unknown");

  const healthTone =
    !serverOnline || health?.status === "degraded"
      ? "text-red-300"
      : health?.status === "ok"
        ? "text-emerald-300"
        : "text-white";

  const metrics: Array<{ title: string; value: string; tone?: string; detail: string }> = [
    {
      title: t("status.health"),
      value: healthValue,
      tone: healthTone,
      detail: health?.version ? `${t("info.version")}: ${health.version}` : t("info.noValue"),
    },
    {
      title: t("status.output"),
      value:
        health?.filesOk === undefined
          ? t("info.unknown")
          : health.filesOk
            ? t("info.ready")
            : t("info.degraded"),
      tone:
        health?.filesOk === undefined
          ? "text-white"
          : health.filesOk
            ? "text-emerald-300"
            : "text-red-300",
      detail: health?.lastError || t("info.noValue"),
    },
    {
      title: t("status.obs"),
      value: !obsData.enabled
        ? t("obs.notConfigured")
        : obsData.connected
          ? t("obs.connectedShort")
          : obsData.reconnecting
            ? t("info.reconnecting")
            : t("obs.disconnected"),
      tone: !obsData.enabled
        ? "text-white"
        : obsData.connected
          ? "text-emerald-300"
          : "text-amber-300",
      detail: obsData.enabled
        ? `${obsData.activeHost || obsData.host || "—"}:${obsData.port || "—"}${
            obsData.connected &&
            obsData.activeHost &&
            obsData.backupHost &&
            obsData.activeHost === obsData.backupHost
              ? " [backup]"
              : ""
          }`
        : t("obs.notConfigured"),
    },
    {
      title: t("obs.process"),
      value: !obsData.enabled ? t("obs.notAvailable") : t(`obs.process.${processState}`),
      tone:
        !obsData.enabled || processState === "unknown"
          ? "text-white"
          : processState === "visible"
            ? "text-emerald-300"
            : processState === "hidden"
              ? "text-amber-300"
              : "text-red-300",
      detail: obsData.processLastCheckedAt
        ? formatDateTime(language, obsData.processLastCheckedAt)
        : t("info.neverChecked"),
    },
    {
      title: t("status.activeScene"),
      value: obsData.currentSceneName || t("info.noValue"),
      tone: obsData.connected ? "text-emerald-300" : "text-white",
      detail: obsData.connected ? t("info.ready") : t("info.offline"),
    },
    {
      title: t("status.projector"),
      value:
        !obsData.enabled || obsData.previewProjector?.enabled === false
          ? t("obs.notAvailable")
          : obsData.previewProjectorOpen === true
            ? t("obs.projector.openShort")
            : obsData.previewProjectorOpen === false
              ? t("obs.projector.notOpenShort")
              : t("obs.projector.unknownShort"),
      tone:
        !obsData.enabled || obsData.previewProjector?.enabled === false
          ? "text-white"
          : obsData.previewProjectorOpen === true
            ? "text-emerald-300"
            : obsData.previewProjectorOpen === false
              ? "text-amber-300"
              : "text-white",
      detail: obsData.enabled ? projectorTarget : t("obs.notConfigured"),
    },
    {
      title: t("status.lastCheck"),
      value: health?.checkedAt ? formatDateTime(language, health.checkedAt) : t("info.neverChecked"),
      detail: obsData.previewProjectorLastCheckedAt
        ? `${t("obs.projectorWindow")}: ${formatDateTime(language, obsData.previewProjectorLastCheckedAt)}`
        : t("info.neverChecked"),
    },
    {
      title: t("info.lastWrite"),
      value: health?.lastWriteAt ? formatDateTime(language, health.lastWriteAt) : t("info.noValue"),
      detail: health?.stateVersion
        ? `${t("info.version")}: ${health.stateVersion}`
        : t("status.noMatch"),
    },
  ];

  return (
    <main className="mx-auto grid max-w-[1440px] gap-4 px-4 py-4 pb-24 sm:px-6 md:pb-10 lg:px-8">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={onExportDiagnostics}
          className="inline-flex min-h-10 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-xs font-bold text-white transition hover:bg-[var(--surface-2)]"
        >
          <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>{t("diagnostics.exportBtn")}</span>
        </button>
        <button
          id="status-refresh"
          type="button"
          disabled={infoBusy}
          onClick={onRefreshAll}
          className="inline-flex min-h-10 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-xs font-bold text-white transition hover:bg-[var(--surface-2)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[var(--accent)] ${infoBusy ? "animate-spin" : ""}`} />
          <span>{infoBusy ? t("status.refreshing") : t("status.refreshAll")}</span>
        </button>
      </div>

      {updateInfo?.updateAvailable && updateInfo.latestVersion ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/12 px-4 py-3 text-xs">
          <div>
            <strong className="text-[var(--accent-soft)]">
              {t("updates.available", {
                latest: updateInfo.latestVersion,
                current: updateInfo.currentVersion,
              })}
            </strong>
          </div>
          <a
            href={updateInfo.downloadUrl || updateInfo.releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 font-bold text-[var(--accent-contrast)] transition hover:bg-[var(--accent-deep)]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t("updates.download")}</span>
          </a>
        </section>
      ) : null}

      <section
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
        aria-label={t("preflight.title")}
      >
        {[
          {
            label: t("preflight.files"),
            ok: health?.filesOk === true,
            detail: health?.filesOk ? t("info.ready") : t("info.degraded"),
          },
          {
            label: t("preflight.obs"),
            ok: !obsData.enabled || Boolean(obsData.connected),
            detail: !obsData.enabled
              ? t("preflight.obsOptional")
              : obsData.connected
                ? t("info.ready")
                : t("info.offline"),
          },
          {
            label: t("preflight.mobile"),
            ok: Boolean(pickBestMobileUrl(tailscale).url),
            detail: tailscale?.funnelActive
              ? "Funnel HTTPS"
              : tailscale?.tailnetUrl
                ? "Tailnet"
                : tailscale?.lanUrls?.length
                  ? "Wi-Fi LAN"
                  : t("preflight.localOnly"),
          },
        ].map((item) => (
          <div
            key={item.label}
            className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 ${
              item.ok
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : "border-amber-500/30 bg-amber-500/10 text-amber-200"
            }`}
          >
            {item.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            )}
            <div className="min-w-0">
              <div className="truncate text-xs font-bold">{item.label}</div>
              <div className="truncate text-[11px] opacity-85">{item.detail}</div>
            </div>
          </div>
        ))}
      </section>

      <section className="grid grid-cols-2 gap-2.5 md:grid-cols-4" aria-label={t("page.status.title")}>
        {metrics.map((m) => (
          <article key={m.title} className="editorial-card min-w-0 p-3.5">
            <span className="font-editorial block text-[10px] font-bold tracking-[0.14em] text-[var(--accent)]">
              {m.title}
            </span>
            <strong className={`mt-1.5 block truncate text-base font-bold ${m.tone ?? "text-white"}`}>
              {m.value}
            </strong>
            <small className="mt-1 block truncate text-[11px] text-[var(--dim)]">{m.detail}</small>
          </article>
        ))}
      </section>

      <section className="editorial-card grid gap-4 p-4 lg:grid-cols-[0.85fr_1.5fr] lg:items-center">
        <div>
          <div className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
            {t("obs.title")}
          </div>
          {obsData.lastError ? (
            <p className="mt-2 text-xs text-red-300">{obsData.lastError}</p>
          ) : (
            <p className="mt-1 text-xs text-[var(--dim)]">
              {obsData.enabled
                ? `${obsData.activeHost || obsData.host || "—"}:${obsData.port || "—"}`
                : t("obs.notConfigured")}
            </p>
          )}
        </div>

        <div className="grid gap-2.5">
          <ObsScenesGrid
            obs={obs}
            language={language}
            pendingScene={pendingScene}
            obsBusy={obsBusy}
            onSwitchScene={onSwitchScene}
          />
          <ObsUtilityButtons
            obs={obs}
            obsBusy={obsBusy}
            obsLaunchBusy={obsLaunchBusy}
            obsTesting={obsTesting}
            obsFocusing={obsFocusing}
            t={t}
            onLaunch={onLaunchObs}
            onRetry={onRetryObs}
            onFocus={onFocusObs}
            onPreview={onPreviewObs}
          />
        </div>
      </section>

      <section className="editorial-card grid gap-3 p-4 lg:grid-cols-[1fr_auto] lg:items-center">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
              {t("tailscale.title")}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider ${
                tailscale?.funnelActive
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : tailscale?.running
                    ? "border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--accent-soft)]"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--dim)]"
              }`}
            >
              {tailscale?.funnelActive
                ? t("tailscale.status.active")
                : tailscale?.running
                  ? t("tailscale.status.ready")
                  : tailscale?.available
                    ? t("tailscale.status.offline")
                    : t("tailscale.status.unavailable")}
            </span>
          </div>
          <p className="text-xs text-[var(--dim)]">{t("tailscale.description")}</p>
          {tailscale?.error ? <p className="text-xs text-red-300">{tailscale.error}</p> : null}
          {tailscale?.funnelActive && tailscale.funnelUrl ? (
            <div className="mt-1 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5">
              <code className="min-w-0 flex-1 truncate font-mono text-sm font-semibold text-emerald-200">
                {tailscale.funnelUrl}
              </code>
              <button
                type="button"
                onClick={() => {
                  if (!tailscale.funnelUrl) return;
                  void navigator.clipboard
                    .writeText(tailscale.funnelUrl)
                    .then(() => onCopiedFunnelUrl())
                    .catch(() => {});
                }}
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3 text-xs font-bold text-emerald-100 transition hover:bg-emerald-500/30"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>{t("tailscale.copyLink")}</span>
              </button>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          {pickBestMobileUrl(tailscale).url ? (
            <button
              type="button"
              onClick={onOpenQrModal}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-xs font-bold text-white transition hover:border-[var(--accent)]/60 hover:bg-[var(--surface-3)]"
            >
              <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{t("mobile.qrButton")}</span>
            </button>
          ) : null}
          {tailscale?.funnelActive ? (
            <button
              type="button"
              disabled={tailscaleBusy}
              onClick={() => onToggleFunnel(false)}
              className="min-h-10 rounded-xl border border-red-500/35 bg-red-500/15 px-4 text-xs font-bold text-red-200 transition hover:bg-red-500/25 disabled:opacity-50"
            >
              {tailscaleBusy ? t("tailscale.updating") : t("tailscale.disable")}
            </button>
          ) : (
            <button
              type="button"
              disabled={tailscaleBusy || !tailscale?.available}
              onClick={() => onToggleFunnel(true)}
              className="min-h-10 rounded-xl border border-[var(--accent)]/45 bg-[var(--accent)]/15 px-4 text-xs font-bold text-[var(--accent-soft)] transition hover:bg-[var(--accent)]/25 disabled:opacity-45"
            >
              {tailscaleBusy ? t("tailscale.updating") : t("tailscale.enable")}
            </button>
          )}
        </div>
      </section>

      <section className="editorial-card grid gap-3.5 p-4">
        <div>
          <div className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
            {t("status.logs")}
          </div>
          <p className="mt-0.5 text-xs text-[var(--dim)]">{t("info.description")}</p>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_auto_auto_auto_auto]">
          <input
            id="logs-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("logs.search")}
            className="col-span-2 min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs text-white outline-none focus:border-[var(--accent)] sm:col-span-1"
          />
          <select
            id="logs-category"
            aria-label={t("logs.allCategories")}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-xs text-white outline-none"
          >
            <option value="">{t("logs.allCategories")}</option>
            <option value="system">{t("info.type.system")}</option>
            <option value="obs">{t("info.type.obs")}</option>
            <option value="projector">{t("info.type.projector")}</option>
            <option value="match">{t("info.type.match")}</option>
          </select>
          <select
            id="logs-level"
            aria-label={t("logs.allLevels")}
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-xs text-white outline-none"
          >
            <option value="">{t("logs.allLevels")}</option>
            <option value="info">INFO</option>
            <option value="success">SUCCESS</option>
            <option value="warning">WARNING</option>
            <option value="error">ERROR</option>
          </select>
          <button
            id="logs-apply"
            type="button"
            disabled={logsBusy}
            onClick={() => onApplyLogFilters({ query: query.trim(), category, level })}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-50"
          >
            <Filter className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{logsBusy ? t("info.refreshing") : t("logs.apply")}</span>
          </button>
          <button
            id="logs-export"
            type="button"
            disabled={logsBusy}
            onClick={() => onExportLogs({ query: query.trim(), category, level })}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{t("logs.export")}</span>
          </button>
        </div>

        <small className="text-[11px] text-[var(--dim)]">
          {t("logs.total", { count: Number.isInteger(logsTotal) ? logsTotal : logs.length })}
        </small>

        {logs.length === 0 ? (
          <div className="rounded-xl border border-[var(--border)] p-6 text-center text-xs text-[var(--dim)]">
            {t("info.noLogs")}
          </div>
        ) : (
          <div className="max-h-80 overflow-auto rounded-xl border border-[var(--border)]" role="log" aria-live="polite">
            {logs.map((entry, idx) => {
              const lvl = ["success", "warning", "error"].includes(entry.level) ? entry.level : "info";
              const badgeTone =
                lvl === "success"
                  ? "border-emerald-500/35 text-emerald-300"
                  : lvl === "warning"
                    ? "border-amber-500/35 text-amber-300"
                    : lvl === "error"
                      ? "border-red-500/35 text-red-300"
                      : "border-[var(--border)] text-[var(--dim)]";
              const catKey = ["system", "obs", "projector", "match"].includes(entry.category)
                ? `info.type.${entry.category}`
                : "info.type.system";
              return (
                <div
                  key={`${entry.at}-${idx}`}
                  className="grid grid-cols-[auto_1fr] items-center gap-x-2.5 gap-y-1 border-b border-[var(--border)] px-3 py-2.5 text-[11px] last:border-b-0 odd:bg-white/[0.015] sm:grid-cols-[140px_auto_1fr] sm:gap-2.5 sm:py-2"
                >
                  <time className="tabular-nums whitespace-nowrap text-[var(--dim)]" dateTime={entry.at}>
                    {formatDateTime(language, entry.at)}
                  </time>
                  <span className={`justify-self-start rounded border px-1.5 py-0.5 text-[9px] font-bold tracking-wider ${badgeTone}`}>
                    {t(catKey)}
                  </span>
                  <span className="col-span-2 min-w-0 break-words text-white sm:col-span-1 sm:truncate" title={entry.message}>
                    {entry.message}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
