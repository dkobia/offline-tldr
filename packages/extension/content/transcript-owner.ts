// Which video the "Show transcript" panel's lines were filled for. YouTube
// keeps the panel in the page when it is closed and across moves to other
// videos inside the site, and nothing in the DOM says whose lines it shows.
// So the content script watches what the panel shows: a change seen at a
// navigation happened on the video being left, and a change seen when the
// transcript is read happened on the video being watched. Lines already
// there when this script started (it was injected into a page that had been
// open a while) are nobody's: the reader is asked to reload rather than
// risk summarizing another video's transcript.

import { transcriptPanelText, youTubeVideoId } from "@offline-tldr/core";

export interface TranscriptOwnerWatch {
  /** The page's address may have changed (an in-site navigation): attribute any change so far to the video being left. */
  navigated(): void;
  /** Whether the panel's lines were filled while the reader was on `videoId`. */
  ownedBy(videoId: string): boolean;
}

export function watchTranscriptOwner(document: Document, currentUrl: () => string): TranscriptOwnerWatch {
  let seen = transcriptPanelText(document);
  /** The video the panel's current lines were filled for; null when unknown or empty. */
  let owner: string | null = null;
  /** The video the reader was on at the last look. */
  let watching = youTubeVideoId(currentUrl());

  /** Attributes a change in the panel since the last look to `to`. */
  const look = (to: string | null) => {
    const text = transcriptPanelText(document);
    if (text !== seen) {
      seen = text;
      owner = text.length === 0 ? null : to;
    }
  };

  return {
    navigated() {
      look(watching);
      watching = youTubeVideoId(currentUrl());
    },
    ownedBy(videoId) {
      // A navigation not heard (no event fired) still changed the address:
      // a change since the last look cannot be placed, so it is nobody's.
      const now = youTubeVideoId(currentUrl());
      look(now === watching ? now : null);
      watching = now;
      return owner !== null && owner === videoId;
    },
  };
}
