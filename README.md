# YouTube Summary

Personal local-first Chrome extension that adds a button to YouTube watch pages, captures available transcripts directly in the browser, summarizes them, and answers transcript-grounded questions with your own OpenAI API key.

## Structure

- `extension/`: Manifest V3 Chrome extension built with TypeScript
- `docs/`: notes and privacy summary

## Extension Setup

```bash
cd extension
npm install
npm run build
```

Then open `chrome://extensions`, enable Developer Mode, choose `Load unpacked`, and select `extension/dist`.

## Notes

- No backend is required. Summaries and transcript-grounded answers are generated directly from the extension through the OpenAI Responses API when you add an API key in extension options.
- Transcript extraction is defensive and uses YouTube page/player data plus visible transcript UI when possible.
- Captured transcript text stays in the browser unless you request a summary or ask a question, in which case the transcript is sent to OpenAI.
