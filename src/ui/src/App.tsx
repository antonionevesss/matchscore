import { WifiOff } from "lucide-react";
import { useState } from "react";
import { BottomNav } from "./components/BottomNav";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Header } from "./components/Header";
import { MobileQrModal } from "./components/MobileQrModal";
import { NoticeStack } from "./components/NoticeStack";
import { ProactiveAlertsBar } from "./components/ProactiveAlertsBar";
import { useMatchController } from "./hooks/useMatchController";
import type { MatchdayAction } from "./lib/types";
import { GamePage } from "./pages/GamePage";
import { LoginPage } from "./pages/LoginPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StatusPage } from "./pages/StatusPage";

export function App() {
  const c = useMatchController();
  const [qrOpen, setQrOpen] = useState(false);

  return (
    <ErrorBoundary language={c.language}>
      {!c.token ? (
        <LoginPage
          language={c.language}
          t={c.t}
          onChangeLanguage={c.setLanguage}
          onLogin={c.login}
        />
      ) : (
        <>
          <Header
            page={c.page}
            language={c.language}
            connection={c.connection}
            connectedClients={c.connectedClients}
            tailscale={c.tailscale}
            t={c.t}
            onSelectPage={c.setPage}
            onChangeLanguage={c.setLanguage}
            onCopyTailscaleLink={() => {
              if (!c.tailscale?.funnelUrl) return;
              void navigator.clipboard
                .writeText(c.tailscale.funnelUrl)
                .then(() => c.setNotice("success", c.t("tailscale.copied")))
                .catch(() => {});
            }}
            onOpenQrModal={() => setQrOpen(true)}
          />

          {c.connection === "offline" || c.showPendingBanner ? (
            <div
              role="status"
              className={`border-b px-4 py-1.5 text-center text-xs font-semibold ${
                c.connection === "offline"
                  ? "border-red-500/30 bg-red-500/15 text-red-200"
                  : "border-[var(--accent)]/30 bg-[var(--accent)]/15 text-[var(--accent-soft)]"
              }`}
            >
              <span className="inline-flex items-center justify-center gap-2">
                {c.connection === "offline" ? <WifiOff className="h-3.5 w-3.5" /> : null}
                {c.connection === "offline"
                  ? c.t("notice.offline")
                  : c.t("notice.pendingQueue", { count: c.pendingCount })}
              </span>
            </div>
          ) : null}

          <ProactiveAlertsBar
            obs={c.obs}
            health={c.health}
            batteryLow={c.batteryLow}
            t={c.t}
          />

          {c.page === "game" ? (
            <GamePage
              snapshot={c.snapshot}
              clockSync={c.clockSync}
              clockStartedAtMs={c.clockStartedAtMs}
              lastSnapshotClientMs={c.lastSnapshotClientMs}
              setupAllowed={c.setupAllowed}
              busy={c.busy}
              obs={c.obs}
              obsBusy={c.obsBusy}
              pendingScene={c.pendingScene}
              plays={c.plays}
              playsBusy={c.playsBusy}
              language={c.language}
              t={c.t}
              periodLabel={c.periodLabel}
              onSendAction={c.sendAction}
              onSetupMatch={c.setupMatch}
              onSwitchObsScene={c.switchObsScene}
              onAddPlay={c.addPlay}
              onUpdatePlayNote={c.updatePlayNote}
              onDeletePlay={c.deletePlay}
              onClearPlays={c.clearPlays}
              onExportPlays={c.exportPlays}
              onCopiedPlays={() => c.setNotice("success", c.t("plays.copied"))}
              onValidationError={(msg) => c.setNotice("error", msg)}
            />
          ) : c.page === "status" ? (
            <StatusPage
              connection={c.connection}
              health={c.health}
              obs={c.obs}
              logs={c.logs}
              logsTotal={c.logsTotal}
              infoBusy={c.infoBusy}
              logsBusy={c.logsBusy}
              obsBusy={c.obsBusy}
              obsLaunchBusy={c.obsLaunchBusy}
              obsTesting={c.obsTesting}
              obsFocusing={c.obsFocusing}
              pendingScene={c.pendingScene}
              language={c.language}
              t={c.t}
              onRefreshAll={() => void c.refreshAll()}
              onApplyLogFilters={c.applyLogFilters}
              onExportLogs={(filters) => void c.exportLogs(filters)}
              onSwitchScene={c.switchObsScene}
              onLaunchObs={() => void c.launchObs()}
              onRetryObs={() => void c.retryObs()}
              onFocusObs={() => void c.focusObs()}
              onPreviewObs={() => void c.previewObs()}
              tailscale={c.tailscale}
              tailscaleBusy={c.tailscaleBusy}
              updateInfo={c.updateInfo}
              onToggleFunnel={(enabled) => void c.toggleTailscaleFunnel(enabled)}
              onCopiedFunnelUrl={() => c.setNotice("success", c.t("tailscale.copied"))}
              onOpenQrModal={() => setQrOpen(true)}
              onExportDiagnostics={() => void c.exportDiagnostics()}
            />
          ) : (
            <SettingsPage
              obsSettings={c.obsSettings}
              obs={c.obs}
              loading={c.obsSettingsLoading}
              saving={c.obsSettingsBusy}
              testing={c.obsTesting}
              obsBusy={c.obsBusy}
              t={c.t}
              onSaveSettings={c.saveObsSettings}
              onTestConnection={c.testObsConnection}
              onProvisionSources={c.provisionObsSources}
              onDownloadTemplate={c.downloadObsSceneTemplate}
              onEnableWebSocket={c.enableObsWebSocket}
              onValidationError={(msg) => c.setNotice("error", msg)}
            />
          )}

          <BottomNav page={c.page} t={c.t} onSelectPage={c.setPage} />

          <MobileQrModal
            open={qrOpen}
            tailscale={c.tailscale}
            t={c.t}
            onClose={() => setQrOpen(false)}
            onCopyUrl={(url) => {
              void navigator.clipboard
                .writeText(url)
                .then(() => c.setNotice("success", c.t("tailscale.copied")))
                .catch(() => {});
            }}
          />
        </>
      )}

      <NoticeStack
        notices={c.notices}
        t={c.t}
        onDismiss={c.dismissNotice}
        onUndo={() => c.sendAction({ type: "UNDO" } as unknown as MatchdayAction)}
      />
    </ErrorBoundary>
  );
}
