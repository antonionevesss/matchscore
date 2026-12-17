import { Download, Plus, Save, Trash2, Wand2, Wifi, Wrench } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { ObsRuntimeState, ObsSettingsPayload } from "../lib/types";

interface SceneRow {
  id: number;
  key: string;
  sceneName: string;
  label: string;
}

interface SettingsPageProps {
  obsSettings: ObsSettingsPayload | null;
  obs: ObsRuntimeState | null;
  loading: boolean;
  saving: boolean;
  testing: boolean;
  obsBusy: boolean;
  t: (key: string) => string;
  onSaveSettings: (payload: ObsSettingsPayload) => Promise<void>;
  onTestConnection: () => Promise<void>;
  onProvisionSources: () => Promise<void>;
  onDownloadTemplate: () => Promise<void>;
  onEnableWebSocket: () => Promise<void>;
  onValidationError: (message: string) => void;
}

export function SettingsPage({
  obsSettings,
  obs,
  loading,
  saving,
  testing,
  obsBusy,
  t,
  onSaveSettings,
  onTestConnection,
  onProvisionSources,
  onDownloadTemplate,
  onEnableWebSocket,
  onValidationError,
}: SettingsPageProps) {
  const [enabled, setEnabled] = useState(false);
  const [host, setHost] = useState("127.0.0.1");
  const [backupHost, setBackupHost] = useState("");
  const [port, setPort] = useState(4455);
  const [password, setPassword] = useState("");
  const [passwordSet, setPasswordSet] = useState(false);
  const [executablePath, setExecutablePath] = useState("");
  const [projectorEnabled, setProjectorEnabled] = useState(true);
  const [autoOpen, setAutoOpen] = useState(true);
  const [monitorIndex, setMonitorIndex] = useState(1);
  const [rows, setRows] = useState<SceneRow[]>([]);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (dirty) return;
    const src = obsSettings ?? {
      enabled: Boolean(obs?.enabled),
      host: obs?.host || "127.0.0.1",
      backupHost: obs?.backupHost || "",
      port: Number(obs?.port || 4455),
      passwordSet: Boolean(obs?.passwordSet),
      executablePath: "",
      scenes: obs?.scenes || {},
      sceneLabels: obs?.sceneLabels || {},
      previewProjector: obs?.previewProjector || { enabled: true, monitorIndex: 1, autoOpen: true },
    };
    setEnabled(Boolean(src.enabled));
    setHost(src.host || "127.0.0.1");
    setBackupHost(src.backupHost || "");
    setPort(Number(src.port || 4455));
    setPassword("");
    setPasswordSet(Boolean(src.passwordSet));
    setExecutablePath(src.executablePath || "");
    setProjectorEnabled(src.previewProjector?.enabled !== false);
    setAutoOpen(Boolean(src.previewProjector?.autoOpen));
    setMonitorIndex(Number(src.previewProjector?.monitorIndex ?? 1));
    setRows(
      Object.entries(src.scenes || {}).map(([key, sceneName], idx) => ({
        id: idx + 1,
        key,
        sceneName,
        label: src.sceneLabels?.[key] || "",
      })),
    );
  }, [obsSettings, obs, dirty]);

  if (loading) {
    return (
      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
        <div className="editorial-card p-8 text-center text-sm text-[var(--dim)]">
          {t("settings.load")}
        </div>
      </main>
    );
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const scenes: Record<string, string> = {};
    const sceneLabels: Record<string, string> = {};
    const keyPattern = /^[a-z][a-z0-9_-]{0,63}$/i;
    const reserved = new Set(["__proto__", "constructor", "prototype"]);

    for (const row of rows) {
      const k = row.key.trim();
      const s = row.sceneName.trim();
      const l = row.label.trim();
      if (!k || !s || !keyPattern.test(k) || reserved.has(k.toLowerCase()) || scenes[k] !== undefined) {
        onValidationError(t("settings.invalidScene"));
        return;
      }
      scenes[k] = s;
      if (l) sceneLabels[k] = l;
    }

    if (Object.keys(scenes).length === 0) {
      onValidationError(t("settings.emptyScenes"));
      return;
    }

    const previousScenes = obsSettings?.scenes || {};
    const previousLabels = obsSettings?.sceneLabels || {};

    setDirty(false);
    void onSaveSettings({
      enabled,
      host: host.trim(),
      backupHost: backupHost.trim(),
      port,
      password,
      executablePath: executablePath.trim(),
      scenes,
      sceneLabels,
      removeSceneKeys: Object.keys(previousScenes).filter((k) => scenes[k] === undefined),
      removeSceneLabelKeys: Object.keys(previousLabels).filter((k) => sceneLabels[k] === undefined),
      previewProjector: {
        enabled: projectorEnabled,
        monitorIndex,
        autoOpen,
      },
    });
  }

  return (
    <main className="mx-auto max-w-[1440px] px-4 py-4 pb-24 sm:px-6 md:pb-10 lg:px-8">
      <form onSubmit={handleSubmit} className="editorial-card grid gap-4 p-4 sm:p-5">
        <section className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
          <label className="flex items-center gap-2.5 text-xs font-semibold text-white">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => {
                setDirty(true);
                setEnabled(e.target.checked);
              }}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            <span>{t("settings.enabled")}</span>
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-[11px] text-[var(--dim)]">
              <span>{t("settings.host")}</span>
              <input
                required
                value={host}
                onChange={(e) => {
                  setDirty(true);
                  setHost(e.target.value);
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-white outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="grid gap-1 text-[11px] text-[var(--dim)]">
              <span>{t("settings.port")}</span>
              <input
                type="number"
                min={1}
                max={65535}
                required
                value={port}
                onChange={(e) => {
                  setDirty(true);
                  setPort(Number(e.target.value));
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-white outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="grid gap-1 text-[11px] text-[var(--dim)] sm:col-span-2">
              <span>{t("settings.backupHost")}</span>
              <input
                value={backupHost}
                placeholder={t("settings.backupHostPlaceholder")}
                onChange={(e) => {
                  setDirty(true);
                  setBackupHost(e.target.value);
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-white outline-none focus:border-[var(--accent)]"
              />
              <small className="text-[10px] text-[var(--dim)]">{t("settings.backupHostHint")}</small>
            </label>
            <label className="grid gap-1 text-[11px] text-[var(--dim)] sm:col-span-2">
              <span>{t("settings.password")}</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder={passwordSet ? "••••••••" : ""}
                value={password}
                onChange={(e) => {
                  setDirty(true);
                  setPassword(e.target.value);
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-white outline-none focus:border-[var(--accent)]"
              />
              <small className="text-[10px] text-[var(--dim)]">{t("settings.passwordHint")}</small>
            </label>
            <label className="grid gap-1 text-[11px] text-[var(--dim)] sm:col-span-2">
              <span>{t("settings.executablePath")}</span>
              <input
                placeholder="C:\Program Files\obs-studio\bin\64bit\obs64.exe"
                value={executablePath}
                onChange={(e) => {
                  setDirty(true);
                  setExecutablePath(e.target.value);
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-white outline-none focus:border-[var(--accent)]"
              />
              <small className="text-[10px] text-[var(--dim)]">{t("settings.executableHint")}</small>
            </label>
          </div>
        </section>

        <section className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
          <div className="font-editorial text-[11px] font-bold tracking-[0.12em] text-[var(--accent)]">
            {t("settings.projector")}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-xs text-white">
              <input
                type="checkbox"
                checked={projectorEnabled}
                onChange={(e) => {
                  setDirty(true);
                  setProjectorEnabled(e.target.checked);
                }}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              <span>{t("settings.projectorEnabled")}</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-white">
              <input
                type="checkbox"
                checked={autoOpen}
                onChange={(e) => {
                  setDirty(true);
                  setAutoOpen(e.target.checked);
                }}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              <span>{t("settings.autoOpen")}</span>
            </label>
            <label className="grid gap-1 text-[11px] text-[var(--dim)]">
              <span>{t("settings.monitorIndex")}</span>
              <input
                type="number"
                min={-1}
                max={1024}
                value={monitorIndex}
                onChange={(e) => {
                  setDirty(true);
                  setMonitorIndex(Number(e.target.value));
                }}
                className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-white outline-none focus:border-[var(--accent)]"
              />
              <small className="text-[10px] text-[var(--dim)]">{t("settings.monitorHint")}</small>
            </label>
          </div>
        </section>

        <section className="grid gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
          <div className="font-editorial text-[11px] font-bold tracking-[0.12em] text-[var(--accent)]">
            {t("settings.scenes")}
          </div>
          <div className="grid gap-2">
            {rows.map((row) => (
              <div key={row.id} className="grid gap-2 sm:grid-cols-[0.7fr_1fr_0.9fr_auto]">
                <input
                  type="text"
                  maxLength={64}
                  value={row.key}
                  placeholder={t("settings.sceneKey")}
                  aria-label={t("settings.sceneKey")}
                  onChange={(e) => {
                    setDirty(true);
                    setRows((prev) =>
                      prev.map((item) => (item.id === row.id ? { ...item, key: e.target.value } : item)),
                    );
                  }}
                  className="min-h-10 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs text-white outline-none focus:border-[var(--accent)]"
                />
                <input
                  type="text"
                  maxLength={160}
                  value={row.sceneName}
                  placeholder={t("settings.sceneName")}
                  aria-label={t("settings.sceneName")}
                  onChange={(e) => {
                    setDirty(true);
                    setRows((prev) =>
                      prev.map((item) =>
                        item.id === row.id ? { ...item, sceneName: e.target.value } : item,
                      ),
                    );
                  }}
                  className="min-h-10 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs text-white outline-none focus:border-[var(--accent)]"
                />
                <input
                  type="text"
                  maxLength={80}
                  value={row.label}
                  placeholder={t("settings.sceneLabel")}
                  aria-label={t("settings.sceneLabel")}
                  onChange={(e) => {
                    setDirty(true);
                    setRows((prev) =>
                      prev.map((item) => (item.id === row.id ? { ...item, label: e.target.value } : item)),
                    );
                  }}
                  className="min-h-10 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs text-white outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={() => {
                    setDirty(true);
                    setRows((prev) => prev.filter((item) => item.id !== row.id));
                  }}
                  className="inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-semibold text-red-300 transition hover:bg-red-500/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span className="sm:hidden">{t("settings.removeScene")}</span>
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              setDirty(true);
              setRows((prev) => [
                ...prev,
                { id: Date.now() + Math.random(), key: "", sceneName: "", label: "" },
              ]);
            }}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-bold text-white transition hover:bg-[var(--surface-3)]"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{t("settings.addScene")}</span>
          </button>
        </section>

        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-xs font-bold text-[var(--accent-contrast)] transition hover:bg-[var(--accent-deep)] disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            <span>{saving ? t("settings.saving") : t("settings.save")}</span>
          </button>
          <button
            type="button"
            disabled={testing || !enabled}
            onClick={() => void onTestConnection()}
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-5 text-xs font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-45"
          >
            <Wifi className="h-4 w-4 text-[var(--accent)]" />
            <span>{testing ? t("settings.testing") : t("settings.test")}</span>
          </button>
        </div>

        <section className="grid gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
          <div>
            <div className="font-editorial text-xs font-bold tracking-[0.14em] text-[var(--accent)]">
              {t("obs.plugAndPlayTitle")}
            </div>
            <p className="mt-0.5 text-xs text-[var(--dim)]">{t("obs.plugAndPlayHint")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={obsBusy || !obs?.enabled || !obs?.connected}
              onClick={() => void onProvisionSources()}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/15 px-3.5 text-xs font-bold text-[var(--accent-soft)] transition hover:bg-[var(--accent)]/25 disabled:opacity-45"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>{t("obs.provisionBtn")}</span>
            </button>
            <button
              type="button"
              onClick={() => void onDownloadTemplate()}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-xs font-bold text-white transition hover:bg-[var(--surface-3)]"
            >
              <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{t("obs.templateBtn")}</span>
            </button>
            <button
              type="button"
              disabled={obsBusy}
              onClick={() => void onEnableWebSocket()}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-xs font-bold text-white transition hover:bg-[var(--surface-3)] disabled:opacity-45"
            >
              <Wrench className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{t("obs.enableWsBtn")}</span>
            </button>
          </div>
        </section>
      </form>
    </main>
  );
}
