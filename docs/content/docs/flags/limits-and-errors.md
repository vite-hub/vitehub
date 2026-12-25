---
title: Flags limits and errors
description: What Flags does when the Database fails, which values count, and every FLAGS diagnostic code.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Limits

- A flag is not an access check. A user can set flags with `userChoice: true`, and the browser sees `public` flags.
- Rules with `users`, `roles`, or `percent` match only signed-in users. There is no visitor cookie.
- A stored rule or choice with a value outside the flag's values counts as absent.
- `percent` is a number from 0 to 100, with two decimals.

## Handle errors

`useFlags()` never fails a request. When the Database fails, each flag uses its default and Flags logs one error. When the Auth user read fails, the request gets the values of a visitor who is not signed in; Flags logs one error, except for a 4xx answer from Auth such as an expired session, which logs nothing. `setFlagChoice()` and the operations return `[error, data]`. Errors in `server/flags.ts` stop the build.

## Diagnostics

See [Flags diagnostics](/docs/flags/diagnostics) for each error and how to fix it.
