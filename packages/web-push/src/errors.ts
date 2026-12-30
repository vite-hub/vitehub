import { defineErrors } from "@vite-hub/runtime"

export const webPushErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/web-push/diagnostics",
  codes: {
    WEB_PUSH_KEYS_UNREADABLE: {
      why: "The stored VAPID private key does not open with `VITEHUB_SECRET`.",
      fix: "Set the `VITEHUB_SECRET` that the app had when it made the key, or add it to `VITEHUB_SECRET_PREVIOUS`. If that secret is lost, delete the row of `vitehub_web_push_keys`. Each browser must then subscribe again.",
      status: 500,
    },
    WEB_PUSH_MESSAGE_INVALID: {
      why: ({ issue }: { issue: string }) => `The message is not valid: ${issue}`,
      fix: "Pass a `title` or `data`, and keep the message below 4 kB. `ttl` is a duration such as `10m` or `1d`.",
      status: 400,
    },
    WEB_PUSH_NOT_INSTALLED: {
      why: "Web Push is off in this app, or the server has not started yet.",
      fix: "Set `webPush: true` in `vitehub()`, and call `webPush` from a server route or a Nitro plugin, not at import time.",
    },
    WEB_PUSH_OPERATION_FAILED: {
      why: ({ action }: { action: string }) => `Web Push could not ${action}.`,
      fix: "Read `error.cause`. Check that the Database answers and that `VITEHUB_SECRET` is set.",
      status: 502,
    },
    WEB_PUSH_SUBSCRIPTION_INVALID: {
      why: "The subscription is not valid, or it is not from a known push service.",
      fix: "Pass `subscription.toJSON()` of the browser, or the endpoint and keys of the native app. The limits page of Web Push lists the services.",
      status: 400,
    },
    WEB_PUSH_TABLES_MISSING: {
      why: "The Database has no `vitehub_web_push_*` tables.",
      fix: "Run `vitehub database generate` to add the Web Push tables to your migrations, then `vitehub database migrate` to apply them. Restart the dev server.",
      status: 500,
    },
  },
})

/** What the browser client throws. It is apart, so a browser does not load the server texts. */
export const webPushClientErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/web-push/diagnostics",
  codes: {
    WEB_PUSH_REQUEST_REFUSED: {
      why: ({ status }: { status: number }) => `The Web Push route did not do what the browser asked. It answered with status ${status}.`,
      fix: "For status 401, sign the user in first. For 429, wait a minute. For another status, read the server log.",
    },
    WEB_PUSH_ROUTES_MISSING: {
      why: "The app has no Web Push routes.",
      fix: "Set `webPush: true` and `auth: true` in `vitehub()`, then restart the server.",
    },
  },
})
