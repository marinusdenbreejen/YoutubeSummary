# Privacy

This extension is designed for personal local use.

- The browser extension reads transcript text that is available to the user on YouTube.
- No backend server receives video titles, URLs, API keys, or transcript text.
- No analytics or tracking are included.
- If you add an OpenAI API key and request a summary or ask a question, the extension sends the transcript and relevant request text directly from your browser to the OpenAI API.
- The OpenAI API key and extension settings are stored in `chrome.storage.local`.
- Cached summaries are stored in `chrome.storage.local` when local cache is enabled.
