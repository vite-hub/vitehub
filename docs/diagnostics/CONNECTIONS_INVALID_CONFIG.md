---
description: Fix invalid Connections options by setting a valid base path, activity retention policy, or Database name.
---

## How to fix it

- If the error names `basePath`, set it to a pathname with a route segment and no query or fragment, such as `basePath: '/_vitehub/connections'`.
- If the error names `activityRetention`, set `maxAge` to a Duration and `maxRecords` to a positive integer, such as `activityRetention: { maxAge: "14d", maxRecords: 10_000 }`. Set `activityRetention: false` to keep all activity.
- If the error names `activityRetention.maxAgeMs`, replace it with `maxAge` and write the same time as a Duration string. For example, replace `maxAgeMs: 2_592_000_000` with `maxAge: "30d"`.
- If the error names `connections.database`, set it to the name of a Database that the app defines, such as `database: 'default'`.
