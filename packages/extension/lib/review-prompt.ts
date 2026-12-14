// Pure local state transitions for the one-time store review footer.
// Holds no page data, URLs, or telemetry: only when this install was first
// seen, a completion counter capped at the prompt threshold, and a permanent
// dismissal flag.

import type { ReviewPromptState } from "@offline-tldr/shared";

export const REVIEW_PROMPT_KEY = "review-prompt";

/** Finished summaries required before the one-time review footer may appear. */
export const REVIEW_MIN_SUCCESSES = 5;

/** Minimum local age (3 days) before the one-time review footer may appear. */
export const REVIEW_MIN_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export const ISSUES_URL = "https://github.com/dkobia/offline-tldr/issues";

export interface ReviewTransition {
  state: ReviewPromptState;
  /** True when the state should be written back to local storage. */
  changed: boolean;
}

/**
 * Normalizes a stored record (or initializes a fresh one with `now`).
 * Capping `successes` at REVIEW_MIN_SUCCESSES keeps the stored state bounded
 * and avoids recording a lifetime usage count.
 */
export function normalizeReviewPrompt(raw: unknown, now: number): ReviewTransition {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      state: { firstSeenAt: now, successes: 0, dismissed: false },
      changed: true,
    };
  }

  const record = raw as Record<string, unknown>;
  let changed = false;

  let firstSeenAt: number;
  if (typeof record["firstSeenAt"] === "number" && Number.isFinite(record["firstSeenAt"]) && record["firstSeenAt"] > 0) {
    firstSeenAt = record["firstSeenAt"];
  } else {
    firstSeenAt = now;
    changed = true;
  }

  let successes: number;
  if (typeof record["successes"] === "number" && Number.isFinite(record["successes"]) && record["successes"] >= 0) {
    const normalized = Math.min(REVIEW_MIN_SUCCESSES, Math.floor(record["successes"]));
    if (normalized !== record["successes"]) {
      changed = true;
    }
    successes = normalized;
  } else {
    successes = 0;
    changed = true;
  }

  let dismissed: boolean;
  if (typeof record["dismissed"] === "boolean") {
    dismissed = record["dismissed"];
  } else {
    dismissed = false;
    changed = true;
  }

  return { state: { firstSeenAt, successes, dismissed }, changed };
}

/**
 * Counts one completed summary toward the threshold. Once dismissed or at the
 * threshold, returns unchanged so no further storage writes happen.
 */
export function recordReviewSuccess(state: ReviewPromptState): ReviewTransition {
  if (state.dismissed || state.successes >= REVIEW_MIN_SUCCESSES) {
    return { state, changed: false };
  }
  return {
    state: { ...state, successes: state.successes + 1 },
    changed: true,
  };
}

/** Marks the review prompt permanently dismissed. */
export function dismissReviewPrompt(state: ReviewPromptState): ReviewTransition {
  if (state.dismissed) {
    return { state, changed: false };
  }
  return {
    state: { ...state, dismissed: true },
    changed: true,
  };
}
