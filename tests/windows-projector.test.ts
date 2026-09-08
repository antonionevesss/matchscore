import assert from "node:assert/strict";
import test from "node:test";
import { isObsPreviewProjectorTitle } from "../src/windows-projector";

test("identifica títulos de projetor de pré-visualização do OBS", () => {
  assert.equal(isObsPreviewProjectorTitle("Windowed Projector (Preview)"), true);
  assert.equal(isObsPreviewProjectorTitle("Projetor em Janela (Pré-visualização)"), true);
  assert.equal(isObsPreviewProjectorTitle("Proyector en ventana (Vista previa)"), true);
  assert.equal(isObsPreviewProjectorTitle("Projecteur fenêtré (Aperçu)"), true);
});

test("não confunde a janela principal ou um projetor de programa com a pré-visualização", () => {
  assert.equal(isObsPreviewProjectorTitle("OBS Studio 31.0.0"), false);
  assert.equal(isObsPreviewProjectorTitle("Windowed Projector (Program)"), false);
  assert.equal(isObsPreviewProjectorTitle(""), false);
});
