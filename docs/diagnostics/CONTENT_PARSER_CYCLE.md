---
description: Break a cycle when a Markdown hook reads a document that already waits for the hook to finish.
---

A Markdown hook read a document that was still being parsed in the same chain of calls. For example, the hook for page A read page B, and the hook for page B read page A. Remove one of these reads.

## Find the cycle

Start with the path in the error message. Check the `file:parsed` hooks that run for this path. List the documents that each hook reads with `collection.get()`. Follow the same steps for those documents until you see a path twice. Include reads from other collections. Two requests can start at different points in the same cycle.

## Change the hook

If a post needs its author's name, let the post read the author. Build the author's list of posts after the author document has loaded. You can also keep the name in a separate data source that both hooks can read.

Test each document on a fresh runtime. Then request both documents together. Check that each read finishes and returns the expected Markdown nodes.
