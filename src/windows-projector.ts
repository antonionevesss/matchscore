import { detectObsProcessIds, type ObsProcessState } from "./obs-launcher";
import { visibleWindowsForProcesses } from "./windows-window";

const PROJECTOR_MARKER = /projector|projetor|proyector|projecteur|projektor|proiettore/;
const PREVIEW_MARKER = /preview|pre visualizacao|previsualizacion|vista previa|apercu|vorschau|anteprima|podglad|voorbeeld/;

export interface ObsDesktopSnapshot {
  processState: ObsProcessState;
  previewProjectorCount: number | null;
}

export function isObsPreviewProjectorTitle(title: string): boolean {
  const normalized = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ");
  return PROJECTOR_MARKER.test(normalized) && PREVIEW_MARKER.test(normalized);
}

/**
 * Performs a single Win32 process + visible-window scan and returns both the
 * OBS process visibility state and the count of visible preview projector
 * windows.
 */
export function inspectObsDesktopState(
  platform: NodeJS.Platform = process.platform,
): ObsDesktopSnapshot {
  if (platform !== "win32") {
    return { processState: "unknown", previewProjectorCount: null };
  }

  const processIds = detectObsProcessIds(platform);
  if (processIds === null) {
    return { processState: "unknown", previewProjectorCount: null };
  }
  if (processIds.length === 0) {
    return { processState: "notDetected", previewProjectorCount: 0 };
  }

  const windows = visibleWindowsForProcesses(new Set(processIds), platform);
  if (windows === null) {
    return { processState: "hidden", previewProjectorCount: null };
  }

  const previewProjectorCount = windows.filter((window) =>
    isObsPreviewProjectorTitle(window.title),
  ).length;
  return {
    processState: windows.length > 0 ? "visible" : "hidden",
    previewProjectorCount,
  };
}

/**
 * Returns the number of visible OBS projector windows, or null when the
 * platform/probe cannot confirm the state without heavy subprocess spawning.
 */
export async function detectObsPreviewProjectors(): Promise<number | null> {
  return inspectObsDesktopState().previewProjectorCount;
}
