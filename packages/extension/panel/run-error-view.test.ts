import { describe, expect, it } from "vitest";
import { NOTHING_TO_SUMMARIZE, runErrorView, type RunErrorContext } from "./run-error-view";

const CHROME: RunErrorContext = { auto: false, platform: "chrome", fileAccess: true };

describe("runErrorView", () => {
  it("keeps auto mode quiet on a page it cannot read", () => {
    for (const code of ["no-content", "page-unsupported"] as const) {
      expect(runErrorView(code, "x", { ...CHROME, auto: true })).toEqual({ quiet: true, text: NOTHING_TO_SUMMARIZE, reprobe: false });
    }
  });

  it("asks quietly for the click a video or PDF needs, in either mode", () => {
    const message = "Click Summarize to read this PDF.";
    expect(runErrorView("needs-click", message, { ...CHROME, auto: true })).toEqual({ quiet: true, text: message, reprobe: false });
    expect(runErrorView("needs-click", message, CHROME)).toEqual({ quiet: true, text: message, reprobe: false });
  });

  it("shows a video's or a PDF's failure in the background's words, as an error that leaves the engine alone", () => {
    const message = "This video has no captions to read.";
    expect(runErrorView("transcript-unavailable", message, CHROME)).toEqual({ quiet: false, text: message, reprobe: false });
    expect(runErrorView("pdf-unreadable", "This PDF is password-protected, so it can’t be read.", { ...CHROME, auto: true })).toEqual({
      quiet: false,
      text: "This PDF is password-protected, so it can’t be read.",
      reprobe: false,
    });
  });

  it("says how to let the extension read a local file when Chrome's file access is off, and only then", () => {
    const off = runErrorView("page-unsupported", "", { ...CHROME, fileAccess: false }).text;
    expect(off).toContain("Allow access to file URLs");
    expect(runErrorView("page-unsupported", "", CHROME).text).not.toContain("Allow access to file URLs");
  });

  it("says Firefox's PDF viewer cannot be read, on Firefox, and only for a tab that looks like a PDF", () => {
    const firefox = (url: string | undefined) => runErrorView("page-unsupported", "", { auto: false, platform: "firefox", fileAccess: undefined, url }).text;
    expect(firefox("https://example.org/reports/Annual.PDF")).toContain("Firefox’s own PDF viewer");
    expect(firefox("file:///Users/someone/notice.pdf#page=2")).toContain("Firefox’s own PDF viewer");
    for (const url of ["about:addons", "https://addons.mozilla.org/en-US/firefox/", "https://example.org/pdf-guide", undefined]) {
      expect(firefox(url), url).not.toContain("PDF");
    }
    expect(runErrorView("page-unsupported", "", { ...CHROME, url: "https://example.org/a.pdf" }).text).not.toContain("Firefox");
  });

  it("keeps the engine errors loud in auto mode, and probes the engine again for them", () => {
    expect(runErrorView("engine-unreachable", "", { ...CHROME, auto: true })).toMatchObject({ quiet: false, reprobe: true });
    expect(runErrorView("model-missing", "m", CHROME).text).toBe("The selected model isn’t available on the server: m");
  });
});
