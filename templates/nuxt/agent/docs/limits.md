# Limits

## Rate limit

Each user can send **20 messages a minute**. The 21st message in the same minute gets a `429` answer, and the chat shows "Too many messages". Uploads have their own limit of 20 requests a minute.

The limits live in `server/api/chats/[id].post.ts` and `server/api/attachments/index.post.ts`.

## Attachments

- Up to 5 files per message.
- Up to 4 MB per file.
- Images, text, JSON, and PDF files.

Files are stored in Blob under the id of the user who uploaded them. Only that user can open them.
