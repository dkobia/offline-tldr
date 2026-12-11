import { describe, expect, it } from "vitest";
import { normalizePresets } from "../lib/settings";
import {
  EXAMPLE_PRESETS,
  MAX_PRESET_INSTRUCTIONS,
  MAX_PRESET_NAME,
  MAX_PRESETS,
  addPreset,
  canAddPreset,
  canMove,
  deletePreset,
  examplesVisible,
  firstInvalidField,
  focusAfterDelete,
  focusAfterMove,
  formatMenu,
  hasPresetErrors,
  movePreset,
  presetErrors,
  presetLabels,
  presetsToSave,
  type PresetDraft,
} from "./presets-view";

const draft = (id: string, name = `Name ${id}`, instructions = `Do ${id}.`): PresetDraft => ({ id, name, instructions });
const ids = (drafts: readonly PresetDraft[]): string[] => drafts.map((entry) => entry.id);

describe("formatMenu", () => {
  it("lists the built-in formats, then the presets in their order", () => {
    const menu = formatMenu([draft("b", "Slack"), draft("a", "Simple")]);
    expect(menu.builtIns).toEqual([
      { value: "bullets", label: "Bullet points" },
      { value: "executive", label: "Executive summary" },
      { value: "one-liner", label: "One-liner" },
    ]);
    expect(menu.presets).toEqual([
      { value: "preset:b", label: "Slack" },
      { value: "preset:a", label: "Simple" },
    ]);
  });

  it("has no presets group without presets", () => {
    expect(formatMenu([]).presets).toEqual([]);
  });
});

describe("examples", () => {
  it("show only while there are no presets", () => {
    expect(examplesVisible([])).toBe(true);
    expect(examplesVisible([draft("a")])).toBe(false);
  });

  it("are four valid presets that settings would keep", () => {
    expect(EXAMPLE_PRESETS.map((example) => example.name)).toEqual(["Explain simply", "Technical takeaways", "3 bullets for Slack", "Key moments"]);
    const added = EXAMPLE_PRESETS.reduce<PresetDraft[]>((drafts, example, i) => addPreset(drafts, `e${i}`, example), []);
    expect(hasPresetErrors(presetErrors(added))).toBe(false);
    expect(normalizePresets(presetsToSave(added))).toEqual(added);
  });

  it("bound Key moments to a few moments, each opening with a time the text gives", () => {
    const keyMoments = EXAMPLE_PRESETS.find((example) => example.name === "Key moments")?.instructions ?? "";
    expect(keyMoments).toMatch(/^At most 8 key moments, the most important ones, in the order they happen, as a bulleted list/);
    expect(keyMoments).toContain("start each bullet with the time it happens, like [4:05]");
    expect(keyMoments).toContain("Use only times the text gives, copied exactly.");
  });
});

describe("adding", () => {
  it("appends an empty preset, or one prefilled from an example", () => {
    expect(addPreset([draft("a")], "b")).toEqual([draft("a"), { id: "b", name: "", instructions: "" }]);
    expect(addPreset([], "x", { name: "N", instructions: "I" })).toEqual([{ id: "x", name: "N", instructions: "I" }]);
  });

  it("stops at MAX_PRESETS", () => {
    const full = Array.from({ length: MAX_PRESETS }, (_, i) => draft(`p${i}`));
    expect(canAddPreset(full.slice(1))).toBe(true);
    expect(canAddPreset(full)).toBe(false);
    expect(addPreset(full, "extra")).toEqual(full);
  });
});

describe("moving", () => {
  const three = [draft("a"), draft("b"), draft("c")];

  it("moves a preset one place up or down", () => {
    expect(ids(movePreset(three, 1, "up"))).toEqual(["b", "a", "c"]);
    expect(ids(movePreset(three, 1, "down"))).toEqual(["a", "c", "b"]);
  });

  it("leaves the order alone at either end", () => {
    expect(ids(movePreset(three, 0, "up"))).toEqual(["a", "b", "c"]);
    expect(ids(movePreset(three, 2, "down"))).toEqual(["a", "b", "c"]);
    expect(canMove(0, 3, "up")).toBe(false);
    expect(canMove(2, 3, "down")).toBe(false);
    expect(canMove(0, 1, "down")).toBe(false);
  });

  it("does not change the list it was given", () => {
    movePreset(three, 0, "down");
    expect(ids(three)).toEqual(["a", "b", "c"]);
  });

  it("keeps focus on the same button, or the other one at the end", () => {
    expect(focusAfterMove(1, 3, "up")).toBe("up");
    expect(focusAfterMove(0, 3, "up")).toBe("down");
    expect(focusAfterMove(2, 3, "down")).toBe("up");
    expect(focusAfterMove(1, 3, "down")).toBe("down");
  });
});

describe("deleting", () => {
  it("removes the preset at the index", () => {
    expect(ids(deletePreset([draft("a"), draft("b"), draft("c")], 1))).toEqual(["a", "c"]);
  });

  it("moves focus to the row that took its place, the new last row, or Add preset", () => {
    expect(focusAfterDelete(1, 2)).toEqual({ row: 1 });
    expect(focusAfterDelete(2, 2)).toEqual({ row: 1 });
    expect(focusAfterDelete(0, 0)).toBe("add");
  });
});

describe("validation", () => {
  it("blocks a preset without a name or instructions", () => {
    const errors = presetErrors([draft("a"), draft("b", "  ", "Do b."), draft("c", "C", " \n ")]);
    expect(errors).toEqual([{}, { name: "Give this preset a name." }, { instructions: "Say what the summary should be like." }]);
    expect(hasPresetErrors(errors)).toBe(true);
    expect(firstInvalidField(errors)).toEqual({ row: 1, field: "name" });
    expect(firstInvalidField(presetErrors([draft("a", "A", "")]))).toEqual({ row: 0, field: "instructions" });
  });

  it("blocks fields over their limits", () => {
    const errors = presetErrors([draft("a", "n".repeat(MAX_PRESET_NAME + 1), "x".repeat(MAX_PRESET_INSTRUCTIONS + 1))]);
    expect(errors).toEqual([{ name: "Use at most 40 characters.", instructions: "Use at most 1,000 characters." }]);
  });

  it("lets finished presets through, trimmed", () => {
    const drafts = [draft("a", "  Simple ", " Explain it simply. ")];
    expect(hasPresetErrors(presetErrors(drafts))).toBe(false);
    expect(firstInvalidField(presetErrors(drafts))).toBeNull();
    expect(presetsToSave(drafts)).toEqual([{ id: "a", name: "Simple", instructions: "Explain it simply." }]);
  });
});

describe("presetLabels", () => {
  it("names the preset in every button", () => {
    expect(presetLabels(draft("a", " Simple "), 0)).toEqual({
      group: "Preset 1: Simple",
      up: "Move “Simple” up",
      down: "Move “Simple” down",
      remove: "Delete “Simple”",
    });
  });

  it("names its place while it has no name", () => {
    expect(presetLabels(draft("a", ""), 2)).toEqual({
      group: "Preset 3",
      up: "Move preset 3 up",
      down: "Move preset 3 down",
      remove: "Delete preset 3",
    });
  });
});
