---
description: Remove circular document reads from Markdown hooks.
---

A Markdown hook read a document that was still being parsed in the same chain of calls. For example, the hook for page A read page B, and the hook for page B read page A. Remove one of these reads.
