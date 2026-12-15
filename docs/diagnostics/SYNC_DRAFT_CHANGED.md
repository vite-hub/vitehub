---
description: The revision in the editor changed or could not be saved before submission.
---

Keep the text visible until the browser has saved it. If another tab edited this draft, compare the two copies before choosing which one to send. A storage failure can also prevent the latest edit from reaching IndexedDB.

Call `snapshot()` after the edit finishes. Pass that snapshot to `enqueue()` and clear it only once the enqueue operation has committed. Text entered while the submission is saving stays in the editor as a new draft.
