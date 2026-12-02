---
description: Create the missing Forms submissions table and apply the migration to the database your app uses in development or production.
---

The Database that Forms uses has no `vitehub_form_submissions` table. Run `vitehub database generate` to add the table to your migrations if you have not generated the migration yet.

In local development, run `vitehub database migrate` and restart the dev server. In production, [apply the migration to the deployed database](/docs/database/migrations#migrate-when-you-deploy). For a native Cloudflare D1 binding, use Wrangler or set `migrateOnDeploy: true`; the local migration command does not apply the migration to the Worker's database.
