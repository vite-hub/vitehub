---
description: "Set a valid byte limit before reading a Forge archive."
---

`readForgeArchive()` rejects an invalid `maxBytes` value before it makes a request. The limit applies to the compressed archive, not the extracted files.

## How to fix it

Pass a non-negative safe integer in bytes, or omit `maxBytes` to use the 64 MiB default.
