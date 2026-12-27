---
description: Finish Markdown document reads before you dispose of the Content runtime.
---

`content.dispose()` closes the Markdown parser. Wait for all collection reads to finish before you call it. If you need to read more documents after disposal, create a new runtime with `defineContent()`.
