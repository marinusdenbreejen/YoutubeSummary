# Transcript Extraction Notes

YouTube transcript extraction is the most fragile part of the extension because the DOM, player data, private endpoints, and Proof-of-Origin token behavior change often.

Current approach:

- Inject `page-bridge.js` at `document_start` in the YouTube page's main world.
- Capture YouTube's own `/api/timedtext`, `/youtubei/v1/get_transcript`, and `/youtubei/v1/player` responses from `fetch` and `XMLHttpRequest`.
- First check whether transcript segments are already visible on the page.
- Then try browser `TextTrack` cues.
- Then parse captured subtitle/player responses.
- Then fetch discovered caption track URLs directly.
- Finally call YouTube's internal transcript endpoint with transcript params found in page data.
- Normalize whitespace, timestamps, and duplicate adjacent rows.
- If extraction fails, show a manual transcript textarea in the sidebar.

Likely maintenance areas:

- YouTube endpoint response shapes.
- Proof-of-Origin token enforcement for subtitles.
- Transcript container selectors.
- Timestamp and segment text selectors.
- Fallback to a local `yt-dlp` helper or ASR if extension-only extraction is not reliable enough.
