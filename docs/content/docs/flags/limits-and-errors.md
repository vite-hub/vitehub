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

`useFlags()` never fails a request. When the Database fails, each flag uses its default, and when the Auth user read fails, the request gets the values of a visitor who is not signed in. Flags logs one error per request. `setFlagChoice()` and the operations return `[error, data]`. Errors in `server/flags.ts` stop the build.

## Diagnostics

| Code | When |
| --- | --- |
| [`FLAGS_CHOICE_INVALID`](/docs/flags/diagnostics/flags_choice_invalid) | A choice is not one of the flag's values. |
| [`FLAGS_CHOICE_REFUSED`](/docs/flags/diagnostics/flags_choice_refused) | A choice for a flag without `userChoice: true`. |
| [`FLAGS_DATABASE_FAILED`](/docs/flags/diagnostics/flags_database_failed) | The Database did not read or store a value. |
| [`FLAGS_DATABASE_OFF`](/docs/flags/diagnostics/flags_database_off) | The app has `server/flags.ts` and `database: false`. |
| [`FLAGS_DEFINITION_INVALID`](/docs/flags/diagnostics/flags_definition_invalid) | `server/flags.ts` has a wrong name, value, or default. |
| [`FLAGS_NOT_INSTALLED`](/docs/flags/diagnostics/flags_not_installed) | Code calls Flags before the app installs it. |
| [`FLAGS_REQUEST_FAILED`](/docs/flags/diagnostics/flags_request_failed) | The browser got no answer of Flags from the flags route. |
| [`FLAGS_RULE_INVALID`](/docs/flags/diagnostics/flags_rule_invalid) | A rule has a wrong value or condition. |
| [`FLAGS_SIGNED_OUT`](/docs/flags/diagnostics/flags_signed_out) | A choice without a signed-in user. |
| [`FLAGS_UNKNOWN`](/docs/flags/diagnostics/flags_unknown) | No flag has this name. |
| [`FLAGS_USER_FAILED`](/docs/flags/diagnostics/flags_user_failed) | Flags could not read the signed-in user. |
