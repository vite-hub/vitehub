import { defineErrors } from "@vite-hub/runtime"

const message = { why: ({ message }: { message: string }) => message }

export const flagsErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/flags/diagnostics",
  codes: {
    FLAGS_CHOICE_INVALID: {
      ...message,
      fix: "Pass `true` or `false` for a flag without `values`, one of its `values` for a flag with them, or `null` to clear the choice.",
      status: 400,
    },
    FLAGS_CHOICE_REFUSED: {
      why: "The flag does not take a user's own choice here.",
      fix: "Set `userChoice: true` on the flag in `server/flags.ts` when each user can choose its value, such as \"try the new editor\". The browser can choose only flags that also have `public: true`. Change other flags with a rule in the Console, `vitehub flags set`, or the flags.set MCP tool.",
      status: 403,
    },
    FLAGS_DATABASE_FAILED: {
      why: "The Database of the flags did not answer.",
      fix: "Read `error.cause` for the Database error. When the cause names a missing table, run `vitehub database generate` and `vitehub database migrate`.",
      status: 503,
    },
    FLAGS_DATABASE_OFF: {
      why: "Flags keeps its rules and the users' choices in the Database, but the app has no Database.",
      fix: "Turn on `database` in `vitehub()`, or remove `server/flags.ts`.",
    },
    FLAGS_DEFINITION_INVALID: {
      ...message,
      fix: "Default-export `defineFlags({ name: { default: false } })` from `server/flags.ts`. A flag name is a JavaScript name, such as `newEditor`. A flag with `values` is a list of strings, and its `default` is one of them.",
    },
    FLAGS_NOT_INSTALLED: {
      why: "The app has no flags. The code runs outside the ViteHub server, or the app has no `server/flags.ts`.",
      fix: "Add `server/flags.ts` that default-exports `defineFlags({ ... })`, then start the app again. In a test, call `installFlags({ definition })` from `@vite-hub/flags/runtime` first.",
    },
    FLAGS_REQUEST_FAILED: {
      why: "The browser got no answer of Flags from the flags route.",
      fix: "Read `error.cause` for the network error or the answer. Check that the app serves `/_vitehub/flags` and that no proxy answers in its place.",
    },
    FLAGS_RULE_INVALID: {
      ...message,
      fix: "Set a rule as `{ value }` for everyone, or add `users` (user ids), `roles`, or `percent` (0 to 100). The value is `true` or `false`, or one of the flag's `values`.",
      status: 400,
    },
    FLAGS_SIGNED_OUT: {
      why: "A user's own choice needs a signed-in user.",
      fix: "Call `setFlagChoice()` in a route that only signed-in users reach, or pass `{ user }` with the user's `id`.",
      status: 401,
    },
    FLAGS_UNKNOWN: {
      why: ({ flag }: { flag: string }) => `The app defines no flag named ${JSON.stringify(flag)}.`,
      fix: "Pass the name of a flag of `server/flags.ts`. `vitehub flags list` shows them.",
      status: 404,
    },
    FLAGS_USER_FAILED: {
      why: "Flags could not read the signed-in user of the request.",
      fix: "Read `error.cause` for the Auth error. `useFlags()` gives the values of a visitor who is not signed in until the user read works again; `setFlagChoice()` stores nothing.",
      status: 503,
    },
  },
})
