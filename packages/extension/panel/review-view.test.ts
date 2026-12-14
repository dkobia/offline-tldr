import { describe, expect, it } from "vitest";
import { ISSUES_URL, REVIEW_MIN_AGE_MS, REVIEW_MIN_SUCCESSES } from "../lib/review-prompt";
import { REVIEW_ACTION_LABEL, REVIEW_ISSUE_LABEL, reviewBannerVisible, settingsFooterModel } from "./review-view";

const STORE_URL = "https://chromewebstore.google.com/detail/offline-tldr-private-ai-s/cgibooiickogggdkhpbmflgookgjpbnl/reviews";
const NOW = 1_700_000_000_000;

describe("reviewBannerVisible", () => {
  const eligible = {
    firstSeenAt: NOW - REVIEW_MIN_AGE_MS,
    successes: REVIEW_MIN_SUCCESSES,
    dismissed: false,
  };

  it("shows when listed, earned, not dismissed, and a finished summary is on screen", () => {
    expect(
      reviewBannerVisible({ state: eligible, storeReviewUrl: STORE_URL, summaryDone: true, now: NOW }),
    ).toBe(true);
  });

  it("hides when there is no store listing (Firefox)", () => {
    expect(
      reviewBannerVisible({ state: eligible, storeReviewUrl: undefined, summaryDone: true, now: NOW }),
    ).toBe(false);
    expect(
      reviewBannerVisible({ state: eligible, storeReviewUrl: "", summaryDone: true, now: NOW }),
    ).toBe(false);
  });

  it("hides before state loads, once dismissed, or without a finished summary", () => {
    expect(
      reviewBannerVisible({ state: null, storeReviewUrl: STORE_URL, summaryDone: true, now: NOW }),
    ).toBe(false);
    expect(
      reviewBannerVisible({ state: { ...eligible, dismissed: true }, storeReviewUrl: STORE_URL, summaryDone: true, now: NOW }),
    ).toBe(false);
    expect(
      reviewBannerVisible({ state: eligible, storeReviewUrl: STORE_URL, summaryDone: false, now: NOW }),
    ).toBe(false);
  });

  it("hides below the completion count or minimum age, including backward clock skew", () => {
    expect(
      reviewBannerVisible({
        state: { ...eligible, successes: REVIEW_MIN_SUCCESSES - 1 },
        storeReviewUrl: STORE_URL,
        summaryDone: true,
        now: NOW,
      }),
    ).toBe(false);
    expect(
      reviewBannerVisible({
        state: { ...eligible, firstSeenAt: NOW - REVIEW_MIN_AGE_MS + 1 },
        storeReviewUrl: STORE_URL,
        summaryDone: true,
        now: NOW,
      }),
    ).toBe(false);
    expect(
      reviewBannerVisible({
        state: { ...eligible, firstSeenAt: NOW + 60_000 },
        storeReviewUrl: STORE_URL,
        summaryDone: true,
        now: NOW,
      }),
    ).toBe(false);
  });
});

describe("settingsFooterModel", () => {
  it("includes version, store review link, and issues link on Chrome", () => {
    expect(
      settingsFooterModel({ version: "0.5.0", storeReviewUrl: STORE_URL, issuesUrl: ISSUES_URL }),
    ).toEqual({
      version: "v0.5.0",
      links: [
        { kind: "review", label: REVIEW_ACTION_LABEL, href: STORE_URL },
        { kind: "issues", label: REVIEW_ISSUE_LABEL, href: ISSUES_URL },
      ],
    });
  });

  it("omits the store review link when unlisted (Firefox) and handles blank version", () => {
    expect(
      settingsFooterModel({ version: "  ", storeReviewUrl: undefined, issuesUrl: ISSUES_URL }),
    ).toEqual({
      version: null,
      links: [{ kind: "issues", label: REVIEW_ISSUE_LABEL, href: ISSUES_URL }],
    });
  });
});
