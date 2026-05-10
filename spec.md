# YouTube Transcript Capture Spec

Version: 0.2.11

## Goal

Provide a local-first Chrome extension that captures YouTube transcripts directly in the browser.

## Current Architecture

- Manifest V3 Chrome extension.
- Main-world page bridge runs at `document_start` on YouTube pages and captures subtitle/player network responses from `fetch` and `XMLHttpRequest`.
- Isolated content script injects a YouTube page button and sidebar.
- Background service worker reads YouTube page/player data from the main world.
- Transcript extraction uses visible transcript UI, browser text tracks, captured YouTube subtitle responses, YouTube caption track URLs, and Innertube transcript data when available.
- No backend server is included.
- No OpenAI or third-party summarization call is included.

## Reliability Boundary

The extension should work best when YouTube itself can fetch subtitles in the active browser session. It cannot guarantee extraction for videos with no captions, inaccessible captions, region/account restrictions, or future YouTube changes that prevent the browser from exposing usable subtitle responses. A local `yt-dlp` helper or ASR transcription fallback would be the next step if extension-only extraction is not enough.

## User Flow

1. User opens a YouTube watch page.
2. Extension injects a transcript capture button.
3. User clicks the button.
4. Extension attempts transcript extraction locally.
5. If extraction succeeds, the sidebar shows searchable transcript lines and a result note.
6. If extraction fails, the sidebar offers a manual transcript textarea.

## Privacy

- Transcript data is read from the current YouTube page.
- Transcript data remains in the browser unless the user copies it elsewhere.
- Extension settings are stored in `chrome.storage.local`.
- No analytics are included.
