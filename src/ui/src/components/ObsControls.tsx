import { Loader2 } from "lucide-react";
import { TRANSLATIONS } from "../lib/i18n";
import type { Language, ObsRuntimeState } from "../lib/types";

const FALLBACK_SCENE_KEYS = ["matchscore", "goal", "sponsors", "music"];

export function getObsSceneEntries(
  obs: ObsRuntimeState | null,
  language: Language,
): Array<{ key: string; label: string }> {
  const scenes = obs?.scenes;
  const keys = scenes && Object.keys(scenes).length > 0 ? Object.keys(scenes) : FALLBACK_SCENE_KEYS;
  return keys.map((key) => {
    const configured = obs?.sceneLabels?.[key];
    if (configured) return { key, label: configured };
    const translationKey = `obs.scene.${key}`;
    const translated = TRANSLATIONS[language]?.[translationKey] ?? TRANSLATIONS.en[translationKey];
    if (translated) return { key, label: translated };
    const fallback = key
      .replaceAll(/[-_]+/g, " ")
      .replace(/\b\w/g, (char) => char.toUpperCase());
    return { key, label: fallback };
  });
}

interface ObsScenesGridProps {
  obs: ObsRuntimeState | null;
  language: Language;
  pendingScene: string | null;
  obsBusy: boolean;
  onSwitchScene: (sceneKey: string) => void;
}

export function ObsScenesGrid({
  obs,
  language,
  pendingScene,
  obsBusy,
  onSwitchScene,
}: ObsScenesGridProps) {
  const entries = getObsSceneEntries(obs, language);
  const disabledBase = Boolean(pendingScene || obsBusy || !obs?.enabled || !obs?.connected);

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {entries.map(({ key, label }) => {
        const active = Boolean(obs?.scenes?.[key] && obs?.currentSceneName === obs.scenes[key]);
        const isPending = pendingScene === key;
        return (
          <button
            key={key}
            type="button"
            disabled={disabledBase}
            onClick={() => onSwitchScene(key)}
            className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-[var(--radius-control)] border px-3 text-center text-xs font-bold tracking-wide transition disabled:cursor-not-allowed disabled:opacity-45 ${
              active
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "border-[var(--border)] bg-[var(--surface-2)] text-white hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)]"
            }`}
          >
            {isPending ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : null}
            <span className="truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface ObsUtilityButtonsProps {
  obs: ObsRuntimeState | null;
  obsBusy: boolean;
  obsLaunchBusy: boolean;
  obsTesting: boolean;
  obsFocusing: boolean;
  t: (key: string, values?: Record<string, string | number>) => string;
  onLaunch: () => void;
  onRetry: () => void;
  onFocus: () => void;
  onPreview: () => void;
}

export function ObsUtilityButtons({
  obs,
  obsBusy,
  obsLaunchBusy,
  obsTesting,
  obsFocusing,
  t,
  onLaunch,
  onRetry,
  onFocus,
  onPreview,
}: ObsUtilityButtonsProps) {
  const monitorIndex = Number(obs?.previewProjector?.monitorIndex ?? 1);
  const projectorOpen = obs?.previewProjectorOpen === true;
  const previewLabel = projectorOpen
    ? Number.isInteger(monitorIndex) && monitorIndex >= 0
      ? t("obs.preview.alreadyOpen", { display: monitorIndex + 1 })
      : t("obs.preview.windowAlreadyOpen")
    : Number.isInteger(monitorIndex) && monitorIndex >= 0
      ? t("obs.preview.open", { display: monitorIndex + 1 })
      : t("obs.preview.openWindow");

  const focusEnabled =
    !obsBusy &&
    !obsFocusing &&
    Boolean(obs?.enabled) &&
    ["visible", "hidden"].includes(obs?.processState ?? "");

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <button
        type="button"
        disabled={obsBusy || obsLaunchBusy || !obs?.enabled}
        onClick={onLaunch}
        className="inline-flex min-h-11 min-w-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-center text-[11px] font-bold text-white transition hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)] disabled:opacity-45"
      >
        <span className="truncate">{obsLaunchBusy ? t("obs.launching") : t("obs.launch")}</span>
      </button>

      <button
        type="button"
        disabled={obsBusy || obsTesting || !obs?.enabled}
        onClick={onRetry}
        className="inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-center text-[11px] font-bold text-white transition hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)] disabled:opacity-45"
      >
        {obsTesting ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" /> : null}
        <span className="truncate">{obsTesting ? t("obs.retrying") : t("obs.retry")}</span>
      </button>

      <button
        type="button"
        disabled={!focusEnabled}
        onClick={onFocus}
        className="inline-flex min-h-11 min-w-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-center text-[11px] font-bold text-white transition hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)] disabled:opacity-45"
      >
        <span className="truncate">{obsFocusing ? t("obs.focusing") : t("obs.focus")}</span>
      </button>

      <button
        type="button"
        disabled={
          obsBusy || !obs?.enabled || !obs?.connected || obs?.previewProjector?.enabled === false
        }
        onClick={onPreview}
        aria-label={t("obs.preview")}
        className={`inline-flex min-h-11 min-w-0 items-center justify-center rounded-[var(--radius-control)] border px-3 text-center text-[11px] font-bold transition disabled:opacity-45 ${
          projectorOpen
            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
            : "border-[var(--border)] bg-[var(--surface-2)] text-white hover:border-[var(--border-strong)] hover:bg-[var(--surface-3)]"
        }`}
      >
        <span className="truncate">{previewLabel}</span>
      </button>
    </div>
  );
}
