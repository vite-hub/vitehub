import { defineDiagnostics } from "nostics"

import type { Diagnostics } from "nostics"

interface RuntimeCodeParams {
  counter?: string
  limit?: string
  message?: unknown
  name?: string
  option?: string
  reason?: string
  suggestion?: string
  url?: string
  value?: string
}

interface RuntimeCodeDefinition {
  why: (params: RuntimeCodeParams) => string
  fix?: string | ((params: RuntimeCodeParams) => string)
}

const dynamicError: RuntimeCodeDefinition = {
  why: ({ message }) => message === undefined ? "" : String(message),
}

type RuntimeErrorCode =
  | "RUNTIME_R0001"
  | "RUNTIME_R0002"
  | "RUNTIME_R0003"
  | "RUNTIME_R0004"
  | "RUNTIME_R0005"
  | "RUNTIME_R0006"
  | "RUNTIME_R0007"
  | "RUNTIME_R0009"
  | "RUNTIME_R0010"
  | "RUNTIME_R0011"
  | "RUNTIME_R0015"
  | "RUNTIME_R0016"
  | "RUNTIME_R0017"
  | "RUNTIME_R0018"
  | "RUNTIME_BODY_LIMIT_INVALID"
  | "RUNTIME_BODY_TOO_LARGE"
  | "RUNTIME_CONSOLE_PATH_INVALID"
  | "RUNTIME_CONSOLE_PROJECT_URL_INVALID"
  | "RUNTIME_CONSOLE_URL_INVALID"
  | "RUNTIME_DELAY_INVALID"
  | "RUNTIME_DURATION_INVALID"
  | "RUNTIME_EVENT_LISTENER_NAME_INVALID"
  | "RUNTIME_EVENT_LOOP_WARNING_INVALID"
  | "RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID"
  | "RUNTIME_EXECUTION_BUDGET_EXCEEDED"
  | "RUNTIME_EXECUTION_BUDGET_LIMIT_INVALID"
  | "RUNTIME_FETCH_BLOCKED"
  | "RUNTIME_FETCH_INTEGRITY_UNSUPPORTED"
  | "RUNTIME_FETCH_REDIRECT_REFUSED"
  | "RUNTIME_FETCH_TOO_MANY_REDIRECTS"
  | "RUNTIME_HIDDEN_ERROR"
  | "RUNTIME_PUBLIC_URL_INVALID"
  | "RUNTIME_RETRIES_INVALID"
  | "RUNTIME_SERIALIZED_RESPONSE_INVALID"

const codes: Record<RuntimeErrorCode, RuntimeCodeDefinition> = {
  RUNTIME_BODY_LIMIT_INVALID: {
    why: ({ limit }) => `\`readBody()\` got \`maxBytes: ${limit}\`, which is not a finite number of 0 or more.`,
    fix: "Pass `maxBytes` as a finite number of 0 or more, such as `1_000_000` for 1 MB.",
  },
  RUNTIME_BODY_TOO_LARGE: {
    why: ({ limit }) => `\`readBody()\` stopped reading because the response body is larger than ${limit} bytes.`,
    fix: "Skip the response, or tell the user that the file is too large. To accept larger bodies, raise `maxBytes` in the `readBody()` call, and keep it as small as the feature needs. To read only the first bytes, pass `truncate: true`.",
  },
  RUNTIME_R0001: { ...dynamicError, fix: "Pass `maxDepth` to `normalizeRuntimeDiagnosticError()` as an integer of 0 or more, or remove it to use the default." },
  RUNTIME_R0002: { ...dynamicError, fix: "Pass `maxErrors` to `normalizeRuntimeDiagnosticError()` as an integer of 1 or more, or remove it to use the default." },
  RUNTIME_R0003: { ...dynamicError, fix: "Pass `maxStringLength` to `normalizeRuntimeDiagnosticError()` as an integer of 64 or more, or remove it to use the default." },
  RUNTIME_R0004: { ...dynamicError, fix: "Read the logs of the process that `vitehub drain` waited for to find why its drain failed, then fix that failure and run `vitehub drain` again." },
  RUNTIME_R0005: { ...dynamicError, fix: "Read the logs of the process that the message names to find why it stopped, then start it again before you run `vitehub drain`." },
  RUNTIME_R0006: { ...dynamicError, fix: "Pass `new ViteHubError()` a nonempty `code` and `message` string within the length limits, and plain JSON `details`." },
  RUNTIME_R0007: { ...dynamicError, fix: "Give the execution authority a valid value for each of `credentials`, `environment`, `filesystem.access`, `filesystem.scope`, `isolation`, `network`, and `processes`." },
  RUNTIME_R0009: { ...dynamicError, fix: "Set `intervalMs` of the process reconciler to a number of milliseconds from 1 to 2147483647." },
  RUNTIME_R0010: { ...dynamicError, fix: "Give the process reconciler a `signal` other than `SIGKILL` or `SIGSTOP`, or set `signal: false`." },
  RUNTIME_R0011: { ...dynamicError, fix: "Call `drain()` of the process reconciler after its callback returns, not from inside the callback." },
  RUNTIME_R0015: { ...dynamicError, fix: "Pass the `Request` of a Fetchable handler, or the event of an H3 or Nitro route, to `getStandardContext()`." },
  RUNTIME_R0016: { ...dynamicError, fix: "Return the body or a `Response` from the handler, in place of setting `~standard.res.body`." },
  RUNTIME_R0017: dynamicError,
  RUNTIME_R0018: dynamicError,
  // Named errors.
  RUNTIME_CONSOLE_PATH_INVALID: {
    why: ({ value }) => `${value} is not a Console path. Use a path that starts with one /, such as /agents/<agent>.`,
    fix: "Pass `hostedConsoleUrl()` a Console path that starts with one `/`, such as `/kv` or `/agents/<agent>/invocations/<id>`.",
  },
  RUNTIME_CONSOLE_PROJECT_URL_INVALID: {
    why: ({ value }) => `${value} is not a project URL. Use the https:// origin of the app, with its base path if it has one.`,
    fix: "Pass `hostedConsoleUrl()` the `https://` origin of the app, or `http://localhost` in development, with its base path and without a user name or password.",
  },
  RUNTIME_CONSOLE_URL_INVALID: {
    why: () => "`VITEHUB_CONSOLE_URL` must be an https origin without a path, or an http origin on localhost.",
    fix: "Set `VITEHUB_CONSOLE_URL` on the server to the origin of your ViteHub Console, such as `https://console.example.com`, with no path, query, or user name. Then restart or deploy the server.",
  },
  RUNTIME_DELAY_INVALID: {
    why: ({ option, value }) => `${option ? `\`${option}\`` : "The delay"} is ${value}, which is not a time that a Date can hold.`,
    fix: "Pass a valid `Date`, or a duration string such as `\"5m\"` or `\"1 day\"`.",
  },
  RUNTIME_DURATION_INVALID: {
    why: ({ option, value }) => `${option ? `\`${option}\`` : "The value"} is ${value}, which is not a duration. A duration is a string with a number of 0 or more and a unit, such as "30s", "5m", or "1 day".`,
    fix: ({ suggestion, value }) => suggestion
      ? `Write the time as a string with a unit: ${value} milliseconds is ${suggestion}.`
      : "Write a number of 0 or more and one unit: `ms`, `s`, `m`, `h`, `d`, or `w`, or a long name such as `minutes` or `days`. For example `\"30s\"`, `\"5m\"`, or `\"1 day\"`.",
  },
  RUNTIME_EVENT_LISTENER_NAME_INVALID: {
    why: ({ name }) => `The package event listener name ${JSON.stringify(name)} is not valid.`,
    fix: "Start the name with `@` and use lowercase letters, digits, and dashes, such as `@webhooks`.",
  },
  RUNTIME_EVENT_LOOP_WARNING_INVALID: {
    why: ({ value }) => `\`watchEventLoop()\` received \`afterMs: ${value}\`. The threshold must be a whole number of milliseconds of 100 or more.`,
    fix: "Pass a whole number of milliseconds of 100 or more, or omit `afterMs` to use the default of 10 000 ms.",
  },
  RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID: {
    why: ({ counter }) => `[vitehub] Execution budget ${counter} amount must be a finite non-negative number.`,
    fix: "Pass `consume()` and the `record*()` methods of the execution budget a finite number of 0 or more.",
  },
  RUNTIME_EXECUTION_BUDGET_EXCEEDED: {
    why: ({ counter }) => `[vitehub] Execution budget exhausted for ${counter}.`,
    fix: "Raise the `executionBudget` limit that `error.counter` names, such as `maxToolCalls`, `maxRetries`, `maxInputBytes`, or `maxOutputBytes`, or give the run less work.",
  },
  RUNTIME_EXECUTION_BUDGET_LIMIT_INVALID: {
    why: () => "[vitehub] Execution budget limits must be finite non-negative numbers.",
    fix: "Set each limit of `executionBudget`, such as `maxToolCalls` or `maxOutputBytes`, to a finite number of 0 or more, or remove it.",
  },
  RUNTIME_FETCH_BLOCKED: {
    why: ({ reason, url }) => `\`publicFetch()\` refused ${url}: ${reason}. It reaches only http and https servers on the public internet.`,
    fix: "If the URL comes from a user or a web page, skip it or tell the user that the address is not public. To reach a server on a private network on purpose, call `fetch()` for that URL with an address that your code controls.",
  },
  RUNTIME_FETCH_INTEGRITY_UNSUPPORTED: {
    why: () => "`publicFetch()` does not support integrity metadata.",
    fix: "Do not pass `integrity` to `publicFetch()`. If you need to verify the response, check its digest against a trusted value before you use it.",
  },
  RUNTIME_FETCH_REDIRECT_REFUSED: {
    why: ({ url }) => `\`publicFetch()\` got a redirect from ${url}, and the request sets \`redirect: "error"\`.`,
    fix: "Remove `redirect: \"error\"` to let `publicFetch()` follow the redirect, or use `redirect: \"manual\"` to read the redirect response yourself.",
  },
  RUNTIME_FETCH_TOO_MANY_REDIRECTS: {
    why: ({ counter, url }) => `\`publicFetch()\` followed more than ${counter} redirects from ${url}.`,
    fix: "Check whether the server redirects in a loop. To read the redirect chain yourself, use `redirect: \"manual\"`.",
  },
  RUNTIME_HIDDEN_ERROR: {
    why: () => "The server failed. The error is not a ViteHub error, so its message and stack stay on the server.",
    fix: "Read the server logs for the error. To send a code, a why, and a fix to the client, return a `ResultError` from `defineErrors()` and pass it to `toResponse()`.",
  },
  RUNTIME_PUBLIC_URL_INVALID: {
    why: () => "`VITEHUB_PUBLIC_URL` must be an http or https origin without a path.",
    fix: "Set `VITEHUB_PUBLIC_URL` on the server to the origin that serves the app, such as `https://shop.example.com`, with no path, query, or user name. Then restart or deploy the server.",
  },
  RUNTIME_RETRIES_INVALID: {
    why: ({ option, value }) => `\`${option}\` is ${value}, which is not valid. Retries are an object with \`limit\`, \`delay\`, \`backoff\` and \`maxDelay\`, and each one is optional.`,
    fix: "Set `limit` to a whole number of 0 or more, `backoff` to `\"constant\"`, `\"linear\"` or `\"exponential\"`, and `delay` and `maxDelay` to durations such as `\"30s\"`. For example `{ limit: 5, delay: \"30s\", backoff: \"exponential\" }`.",
  },
  RUNTIME_SERIALIZED_RESPONSE_INVALID: {
    why: () => "Invalid serialized Response",
    fix: "Pass `deserializeResponse()` the record that `serializeResponse()` returned, unchanged. Check it first with `isSerializedResponse()`.",
  },
}

export const runtimeErrorDiagnostics: Diagnostics<typeof codes, []> = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/runtime-diagnostics",
  codes,
})
