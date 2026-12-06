---
description: "Fix invalid Daemon database results by returning rows from your adapter, including an empty array when the query returns no rows."
---

The Daemon store uses SQL to read and update the cursor and runtime status. Its Database adapter must return row objects, even for a statement that returns no rows. In that case, return an empty array.

If you use a custom adapter, return the array directly or wrap it in an object with a `rows` property. A count of affected rows is not a substitute for the rows returned by the query.
