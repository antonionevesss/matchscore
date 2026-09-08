import { detectObsProcessIds } from "./obs-launcher";
import { visibleWindowsForProcesses } from "./windows-window";

const PROJECTOR_MARKER = /projector|projetor|proyector|projecteur|projektor|proiettore/;
const PREVIEW_MARKER = /preview|pre visualizacao|previsualizacion|vista previa|apercu|vorschau|anteprima|podglad|voorbeeld/;

export function isObsPreviewProjectorTitle(title: string): boolean {
  const normalized = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ");
  return PROJECTOR_MARKER.test(normalized) && PREVIEW_MARKER.test(normalized);
}

/**
 * Returns the number of visible OBS projector windows, or null when the
 * platform/probe cannot confirm the state without heavy subprocess spawning.
 */
export async function detectObsPreviewProjectors(): Promise<number | null> {
  if (process.platform !== "win32") return null;

  const processIds = detectObsProcessIds();
  if (processIds === null) return null;
  if (processIds.length === 0) return 0;

  const windows = visibleWindowsForProcesses(new Set(processIds));
  if (windows === null) return null;
  return windows.filter((window) => isObsPreviewProjectorTitle(window.title)).length;
}
