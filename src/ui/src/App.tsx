import { BottomNav } from "./components/BottomNav";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Header } from "./components/Header";
import { NoticeStack } from "./components/NoticeStack";
import { useMatchController } from "./hooks/useMatchController";
import type { MatchdayAction } from "./lib/types";
import { GamePage } from "./pages/GamePage";
import { LoginPage } from "./pages/LoginPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StatusPage } from "./pages/StatusPage";

export function App() {
  const c = useMatchController();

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
            t={c.t}
            onSelectPage={c.setPage}
            onChangeLanguage={c.setLanguage}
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
              language={c.language}
              t={c.t}
              periodLabel={c.periodLabel}
              onSendAction={c.sendAction}
              onSetupMatch={c.setupMatch}
              onSwitchObsScene={c.switchObsScene}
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
            />
          ) : (
            <SettingsPage
              obsSettings={c.obsSettings}
              obs={c.obs}
              loading={c.obsSettingsLoading}
              saving={c.obsSettingsBusy}
              testing={c.obsTesting}
              t={c.t}
              onSaveSettings={c.saveObsSettings}
              onTestConnection={c.testObsConnection}
              onValidationError={(msg) => c.setNotice("error", msg)}
            />
          )}

          <BottomNav page={c.page} t={c.t} onSelectPage={c.setPage} />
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
