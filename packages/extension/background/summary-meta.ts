// What a summary's entry says about how it was written: the format as the
// format menu shows it and the model that wrote it. The background sets them
// when a run starts, from the settings it runs with; the panel shows them in
// its quiet line and in a download's frontmatter.

import type { Settings, SummaryMeta } from "@offline-tldr/shared";
import { ENGINE_LABELS, FORMAT_LABELS, isServerEngine, presetIdOf, resolveFormat } from "../lib/settings";
import { BUILT_IN_MODEL_NAME } from "./engines/built-in";

/** The format and model of a run with these settings. */
export function runMeta(settings: Pick<Settings, "engine" | "model" | "format" | "presets">): Required<Pick<SummaryMeta, "format" | "model">> {
  return { format: formatLabel(settings), model: modelLabel(settings) };
}

/** The format menu's label for the run's format: a preset by its name, a built-in format by its label (and a preset that is gone as the bullet points it falls back to). */
export function formatLabel(settings: Pick<Settings, "format" | "presets">): string {
  const id = presetIdOf(settings.format);
  const preset = id === null ? undefined : settings.presets.find((candidate) => candidate.id === id);
  if (preset) {
    return preset.name;
  }
  const { format } = resolveFormat(settings);
  return format === "custom" ? FORMAT_LABELS.bullets : FORMAT_LABELS[format];
}

/** What writes the summary: the built-in model by name, a server's model as named in settings, or the server's label when no model is named. */
export function modelLabel(settings: Pick<Settings, "engine" | "model">): string {
  if (!isServerEngine(settings.engine)) {
    return BUILT_IN_MODEL_NAME;
  }
  const model = settings.model.trim();
  return model.length > 0 ? model : ENGINE_LABELS[settings.engine];
}
