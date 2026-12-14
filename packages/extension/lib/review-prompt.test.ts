import { describe, expect, it } from "vitest";
import {
  REVIEW_MIN_SUCCESSES,
  dismissReviewPrompt,
  normalizeReviewPrompt,
  recordReviewSuccess,
} from "./review-prompt";

const NOW = 1_700_000_000_000;

describe("normalizeReviewPrompt", () => {
  it("initializes missing or non-object storage with now and marks changed", () => {
    for (const raw of [undefined, null, "bad", 42, []]) {
      expect(normalizeReviewPrompt(raw, NOW)).toEqual({
        state: { firstSeenAt: NOW, successes: 0, dismissed: false },
        changed: true,
      });
    }
  });

  it("keeps a valid record unchanged", () => {
    const stored = { firstSeenAt: NOW - 1000, successes: 3, dismissed: false };
    expect(normalizeReviewPrompt(stored, NOW)).toEqual({
      state: stored,
      changed: false,
    });
  });

  it("repairs invalid fields and clamps successes to the threshold", () => {
    expect(
      normalizeReviewPrompt({ firstSeenAt: -5, successes: 2.9, dismissed: "yes" }, NOW),
    ).toEqual({
      state: { firstSeenAt: NOW, successes: 2, dismissed: false },
      changed: true,
    });

    expect(
      normalizeReviewPrompt({ firstSeenAt: NOW - 10, successes: REVIEW_MIN_SUCCESSES + 99, dismissed: false }, NOW),
    ).toEqual({
      state: { firstSeenAt: NOW - 10, successes: REVIEW_MIN_SUCCESSES, dismissed: false },
      changed: true,
    });

    expect(
      normalizeReviewPrompt({ firstSeenAt: Number.NaN, successes: -1, dismissed: true }, NOW),
    ).toEqual({
      state: { firstSeenAt: NOW, successes: 0, dismissed: true },
      changed: true,
    });
  });
});

describe("recordReviewSuccess", () => {
  it("increments up to REVIEW_MIN_SUCCESSES and then stops changing", () => {
    let state = { firstSeenAt: NOW, successes: 0, dismissed: false };
    for (let i = 1; i <= REVIEW_MIN_SUCCESSES; i++) {
      const next = recordReviewSuccess(state);
      expect(next.changed).toBe(true);
      expect(next.state.successes).toBe(i);
      state = next.state;
    }
    const atCap = recordReviewSuccess(state);
    expect(atCap.changed).toBe(false);
    expect(atCap.state).toEqual(state);
  });

  it("does not change once dismissed", () => {
    const dismissed = { firstSeenAt: NOW, successes: 1, dismissed: true };
    expect(recordReviewSuccess(dismissed)).toEqual({ state: dismissed, changed: false });
  });
});

describe("dismissReviewPrompt", () => {
  it("sets dismissed once and is idempotent", () => {
    const first = dismissReviewPrompt({ firstSeenAt: NOW, successes: 5, dismissed: false });
    expect(first).toEqual({
      state: { firstSeenAt: NOW, successes: 5, dismissed: true },
      changed: true,
    });
    const second = dismissReviewPrompt(first.state);
    expect(second).toEqual({ state: first.state, changed: false });
  });
});
