// Pure view-model for the one-time store review footer and the permanent
// Settings footer. DOM-free and unit-tested; main.ts only renders and wires.

import type { ReviewPromptState } from "@offline-tldr/shared";
import { REVIEW_MIN_AGE_MS, REVIEW_MIN_SUCCESSES } from "../lib/review-prompt";

export const REVIEW_COPY = "Finding Offline TL;DR useful? A short review helps others find it.";
export const REVIEW_ACTION_LABEL = "Leave a review";
export const REVIEW_ISSUE_LABEL = "Report an issue";
export const REVIEW_DISMISS_LABEL = "Dismiss";

export interface ReviewBannerInput {
  state: ReviewPromptState | null;
  storeReviewUrl: string | undefined;
  /** True only when a finished summary is currently displayed (not empty, running, or error). */
  summaryDone: boolean;
  now: number;
}

/**
 * Whether the one-time review footer should appear under the summary view.
 * Shown only on builds with a store listing, after enough finished summaries
 * and days of use, while a finished summary is on screen, and never again
 * once dismissed or followed.
 */
export function reviewBannerVisible({ state, storeReviewUrl, summaryDone, now }: ReviewBannerInput): boolean {
  if (!storeReviewUrl || state === null || state.dismissed || !summaryDone) {
    return false;
  }
  return state.successes >= REVIEW_MIN_SUCCESSES && now - state.firstSeenAt >= REVIEW_MIN_AGE_MS;
}

export interface FooterLink {
  kind: "review" | "issues";
  label: string;
  href: string;
}

export interface SettingsFooterModel {
  /** Formatted version string (for example, "v0.5.0"), or null when unavailable. */
  version: string | null;
  links: readonly FooterLink[];
}

export function settingsFooterModel({
  version,
  storeReviewUrl,
  issuesUrl,
}: {
  version: string;
  storeReviewUrl: string | undefined;
  issuesUrl: string;
}): SettingsFooterModel {
  const trimmed = version.trim();
  const links: FooterLink[] = [];
  if (storeReviewUrl) {
    links.push({ kind: "review", label: REVIEW_ACTION_LABEL, href: storeReviewUrl });
  }
  links.push({ kind: "issues", label: REVIEW_ISSUE_LABEL, href: issuesUrl });
  return {
    version: trimmed.length > 0 ? `v${trimmed}` : null,
    links,
  };
}
