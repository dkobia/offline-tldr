// Pure policy for the reader's presets: the format menu's entries, the
// Presets section of the settings form (examples, adding, moving, deleting,
// where focus goes after each), and the messages that block saving an
// unfinished preset. DOM-free so it is unit-testable; main.ts paints.

import { MAX_PRESET_INSTRUCTIONS, MAX_PRESET_NAME, MAX_PRESETS } from "@offline-tldr/core";
import type { BuiltInFormat, Preset } from "@offline-tldr/shared";
import { FORMAT_LABELS, presetFormat } from "../lib/settings";

export { MAX_PRESET_INSTRUCTIONS, MAX_PRESET_NAME, MAX_PRESETS };

/** A preset as the form holds it: the fields as typed, untrimmed, until Save. */
export type PresetDraft = Preset;

export interface MenuOption {
  value: string;
  label: string;
}

/** The format menu: the built-in formats, then the presets in their order (a group the menu omits when empty). */
export function formatMenu(presets: readonly Preset[]): { builtIns: MenuOption[]; presets: MenuOption[] } {
  return {
    builtIns: (Object.keys(FORMAT_LABELS) as BuiltInFormat[]).map((format) => ({ value: format, label: FORMAT_LABELS[format] })),
    presets: presets.map((preset) => ({ value: presetFormat(preset.id), label: preset.name })),
  };
}

/** The label of the menu's group of presets. */
export const PRESETS_GROUP_LABEL = "Your presets";

/** Offered, one click each, while there are no presets. */
export const EXAMPLE_PRESETS: readonly { name: string; instructions: string }[] = [
  {
    name: "Explain simply",
    instructions: "Explain it simply, for someone new to the topic: short sentences, everyday words, and no jargon.",
  },
  {
    name: "Technical takeaways",
    instructions: "Technical takeaways only, as a numbered list: how it works, the key numbers, and the limitations.",
  },
  {
    name: "3 bullets for Slack",
    instructions: "Exactly 3 bullet points for a Slack message, each under 15 words.",
  },
  {
    // For a video's transcript, whose paragraphs carry their times. Bounded:
    // a long video's notes carry a time each, and unbounded, every note
    // became a moment, far past the word cap.
    name: "Key moments",
    instructions:
      "At most 8 key moments, the most important ones, in the order they happen, as a bulleted list: start each bullet with the time it happens, like [4:05], then say what happens in one short sentence. Use only times the text gives, copied exactly.",
  },
];

/** Shown at the limit, beside the disabled Add preset button. */
export const PRESET_LIMIT_HINT = `Up to ${MAX_PRESETS} presets.`;

/** Shown when Save finds a preset that is not finished. */
export const PRESETS_INVALID_MESSAGE = "Give every preset a name and instructions, or delete it.";

/** Whether the examples show: only while there are no presets. */
export function examplesVisible(drafts: readonly PresetDraft[]): boolean {
  return drafts.length === 0;
}

/** Whether another preset can be added. */
export function canAddPreset(drafts: readonly PresetDraft[]): boolean {
  return drafts.length < MAX_PRESETS;
}

/** A new preset at the end: empty, or prefilled from an example. Its id is the caller's (crypto.randomUUID in the panel). */
export function addPreset(drafts: readonly PresetDraft[], id: string, example?: { name: string; instructions: string }): PresetDraft[] {
  if (!canAddPreset(drafts)) {
    return [...drafts];
  }
  return [...drafts, { id, name: example?.name ?? "", instructions: example?.instructions ?? "" }];
}

export type MoveDirection = "up" | "down";

/** Whether the preset at `index` can move that way. */
export function canMove(index: number, count: number, direction: MoveDirection): boolean {
  return direction === "up" ? index > 0 && index < count : index >= 0 && index < count - 1;
}

/** The presets with the one at `index` moved one place; unchanged when it cannot move. */
export function movePreset(drafts: readonly PresetDraft[], index: number, direction: MoveDirection): PresetDraft[] {
  const next = [...drafts];
  if (!canMove(index, drafts.length, direction)) {
    return next;
  }
  const to = direction === "up" ? index - 1 : index + 1;
  const [moved] = next.splice(index, 1);
  if (moved) {
    next.splice(to, 0, moved);
  }
  return next;
}

/**
 * Which move button keeps focus after a move, on the preset's new row: the
 * same one, unless the preset reached the end it moved toward, where that
 * button is disabled and the other one takes focus.
 */
export function focusAfterMove(index: number, count: number, direction: MoveDirection): MoveDirection {
  if (canMove(index, count, direction)) {
    return direction;
  }
  return direction === "up" ? "down" : "up";
}

export function deletePreset(drafts: readonly PresetDraft[], index: number): PresetDraft[] {
  return drafts.filter((_, at) => at !== index);
}

/**
 * Where focus goes after deleting the preset at `index`, with `remaining`
 * presets left: the Delete button of the row that took its place, or of the
 * new last row, or (when none are left) the Add preset button.
 */
export function focusAfterDelete(index: number, remaining: number): { row: number } | "add" {
  if (remaining === 0) {
    return "add";
  }
  return { row: Math.min(index, remaining - 1) };
}

/** What is wrong with each field of a preset, if anything. */
export interface PresetErrors {
  name?: string;
  instructions?: string;
}

/** Per preset, in order: the field messages that block saving. */
export function presetErrors(drafts: readonly PresetDraft[]): PresetErrors[] {
  return drafts.map(({ name, instructions }) => {
    const errors: PresetErrors = {};
    const trimmedName = name.trim();
    const trimmedInstructions = instructions.trim();
    if (trimmedName.length === 0) {
      errors.name = "Give this preset a name.";
    } else if (trimmedName.length > MAX_PRESET_NAME) {
      errors.name = `Use at most ${MAX_PRESET_NAME} characters.`;
    }
    if (trimmedInstructions.length === 0) {
      errors.instructions = "Say what the summary should be like.";
    } else if (trimmedInstructions.length > MAX_PRESET_INSTRUCTIONS) {
      errors.instructions = `Use at most ${MAX_PRESET_INSTRUCTIONS.toLocaleString("en")} characters.`;
    }
    return errors;
  });
}

export function hasPresetErrors(errors: readonly PresetErrors[]): boolean {
  return errors.some((error) => error.name !== undefined || error.instructions !== undefined);
}

/** The first field to fix, for focus after a blocked save. */
export function firstInvalidField(errors: readonly PresetErrors[]): { row: number; field: "name" | "instructions" } | null {
  for (const [row, error] of errors.entries()) {
    if (error.name !== undefined) {
      return { row, field: "name" };
    }
    if (error.instructions !== undefined) {
      return { row, field: "instructions" };
    }
  }
  return null;
}

/** The presets as Save stores them: trimmed, in order. */
export function presetsToSave(drafts: readonly PresetDraft[]): Preset[] {
  return drafts.map(({ id, name, instructions }) => ({ id, name: name.trim(), instructions: instructions.trim() }));
}

/** The accessible names of a preset's row and its buttons, which name the preset (or its place, while it has no name). */
export function presetLabels(draft: PresetDraft, index: number): { group: string; up: string; down: string; remove: string } {
  const name = draft.name.trim();
  const subject = name.length > 0 ? `“${name}”` : `preset ${index + 1}`;
  return {
    group: name.length > 0 ? `Preset ${index + 1}: ${name}` : `Preset ${index + 1}`,
    up: `Move ${subject} up`,
    down: `Move ${subject} down`,
    remove: `Delete ${subject}`,
  };
}
