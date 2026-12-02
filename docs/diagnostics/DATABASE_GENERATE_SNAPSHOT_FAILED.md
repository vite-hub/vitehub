---
description: "Fix a schema snapshot that ViteHub cannot prepare during migration generation."
---

`vitehub database generate` could not read the migration history or prepare a schema snapshot. The error gives the reason. Check the Drizzle Kit output, compare the migration snapshots with version control, and make sure the Database Definitions load with a supported Drizzle Kit version.

If the command created a custom migration folder before the snapshot failed, do not apply that migration. Remove the new folder before running `generate` again. Do not remove any migration that a database has already applied.
