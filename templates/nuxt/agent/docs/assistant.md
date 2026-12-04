# The assistant

The assistant answers in the web chat, in Slack, and in Discord. It is one Agent in `server/agents/assistant.ts`, so every place gets the same tools and instructions.

## Tools

- **Shell**: searches and reads the files in its Workspace with `rg`, `cat`, `ls`, and `find`.
- **Files**: writes notes in `notes/`. The docs in `docs/` are read-only.
- **Read a page**: on Cloudflare, opens a page on a host in `READ_PAGE_HOSTS` in a headless browser and reads the text.
- **Gmail**: searches and reads the inbox of the connected Google account.

## Chats

Only the owner can sign in and use the assistant. An account becomes the owner when it enters the code from `vitehub auth claim`. Each owner account gets its own chats. The server saves a chat after each answer, so a reload or another tab shows the same history.
