import { defineErrors } from "@vite-hub/runtime"

export const pushErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/push/diagnostics",
  codes: {
    PUSH_KEYS_UNREADABLE: {
      why: "The stored VAPID private key does not open with `VITEHUB_SECRET`.",
      fix: "Set the `VITEHUB_SECRET` that the app had when it made the key, or add it to `VITEHUB_SECRET_PREVIOUS`. If that secret is lost, delete the row of `vitehub_push_keys`. Each browser must then subscribe again.",
      status: 500,
    },
    PUSH_MESSAGE_INVALID: {
      why: ({ issue }: { issue: string }) => `The message is not valid: ${issue}`,
      fix: "Pass a `title` or `data`, and keep the message below 4 kB. `ttl` is a duration such as `10m` or `1d`.",
      status: 400,
    },
    PUSH_NOT_INSTALLED: {
      why: "Push is off in this app, or the server has not started yet.",
      fix: "Set `push: true` in `vitehub()`, and call `push` from a server route or a Nitro plugin, not at import time.",
    },
    PUSH_OPERATION_FAILED: {
      why: ({ action }: { action: string }) => `Push could not ${action}.`,
      fix: "Read `error.cause`. Check that the Database answers and that `VITEHUB_SECRET` is set.",
      status: 502,
    },
    PUSH_SUBSCRIPTION_INVALID: {
      why: "The subscription is not valid, or it is not from a known push service.",
      fix: "Pass `subscription.toJSON()` of the browser, or the endpoint and keys of the native app. The limits page of Push lists the services.",
      status: 400,
    },
    PUSH_TABLES_MISSING: {
      why: "The Database has no `vitehub_push_*` tables.",
      fix: "Run `vitehub database generate` to add the Push tables to your migrations, then `vitehub database migrate` to apply them. Restart the dev server.",
      status: 500,
    },
  },
})
