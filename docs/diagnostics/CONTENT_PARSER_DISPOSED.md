---
description: Finish Markdown document reads before you dispose of the Content runtime.
---

`content.dispose()` closes the Markdown parser. Wait for all collection reads to finish before you call it. If you need to read more documents after disposal, create a new runtime with `defineContent()`.

## Find the early call

Check where the app creates the runtime and where it closes it. If several requests share one runtime, a cleanup call at the end of the first request can close the parser while other requests still use it. A later read can fail even if the same document loaded successfully before.

## Keep the runtime open

Let the code that creates the runtime close it. For a server, stop accepting requests and wait for active requests to finish before you dispose of the shared runtime. For a script, await the result of each read inside the `try` block before the `finally` block runs.

In tests, create a runtime for each test that needs its own cleanup. Wait for the test to finish before you close that runtime.
