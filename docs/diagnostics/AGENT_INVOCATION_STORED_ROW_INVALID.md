---
description: "A stored Agent Invocation record or summary is not valid JSON or does not match the stored format."
seo.title: "AGENT_INVOCATION_STORED_ROW_INVALID: invalid Invocation row"
---

A D1 or Postgres Agent Invocation store could not read a stored record or summary. The message names the store, the field, and whether the problem is invalid JSON or an invalid shape.

## Fix it

Restore the affected row from a valid backup. Remove the invalid row only if you no longer need its Invocation history.
