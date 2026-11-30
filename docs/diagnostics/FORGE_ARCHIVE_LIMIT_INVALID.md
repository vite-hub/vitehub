---
description: "Pass a non-negative safe integer for the Forge archive byte limit, or omit the limit to use the 64 MiB default."
---

`readForgeArchive()` rejects an invalid `maxBytes` value before it makes a request. The limit applies to the compressed archive, not the extracted files.

## How to fix it

Pass a non-negative safe integer in bytes, or omit `maxBytes` to use the 64 MiB default.
