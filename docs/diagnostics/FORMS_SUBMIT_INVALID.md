---
description: Handle a Forms submission rejected with HTTP 400. Show field errors, whole-form errors, or the server message.
---

`submitForm()` received HTTP `400`. This can mean rejected form values, a malformed request body, or an invalid `Idempotency-Key`.

Use `fieldErrors(error)` to show messages beside inputs. Show issues whose `path` is empty separately, because they apply to the whole form. If there are no issues, show `error.message` for the server's explanation. See [Read errors](/docs/forms/client#read-errors).
