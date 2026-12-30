import { defineErrors } from "@vite-hub/runtime"

interface DeliveryFailure {
  driver: string
  providerStatus?: number
  quota?: "daily" | "monthly"
  canRetry?: boolean
}

const checkDelivery = "The provider may have accepted the message. Check its delivery logs before sending again."
const resendRetry = "Retry with backoff using the same message and idempotency key within 24 hours of the original request. After that, check its delivery logs before sending again."

const driverProblems = {
  "batchSize": "The Email driver `batchSize` must be a positive integer.",
  "definition": "`createEmail()` expects an object with a `driver`.",
  "name": "The Email driver name must be a non-empty string.",
  "not-object": "The Email driver must be an object.",
  "send": "The Email driver `send` must be a function.",
} as const

const outboxProblems = {
  limit: "`email.outbox.limit` must be an integer from 1 to 1000.",
  type: "`email.outbox` must be `false` or an object.",
} as const

const frontmatterProblems = {
  key: (key: string) => `Email templates read only \`subject\` from frontmatter, and this template sets \`${key}\`.`,
  subject: () => "The `subject` frontmatter of an Email template must be a string.",
} as const

export type EmailDriverProblem = keyof typeof driverProblems
export type EmailOutboxProblem = keyof typeof outboxProblems
export type EmailFrontmatterProblem = keyof typeof frontmatterProblems

export const emailErrorDiagnostics = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/email/diagnostics",
  codes: {
    // Runtime errors.
    EMAIL_AUTHENTICATION: {
      why: ({ driver }: { driver: string }) => `The ${driver} Email provider rejected the credentials.`,
      fix: ({ driver }: { driver: string }) => driver === "smtp"
        ? "Check the SMTP user and password, and confirm the relay allows this sender."
        : driver === "resend"
          ? "Check that the Resend API key exists and is active. Check that it allows sending from this verified domain."
          : driver === "posthog"
            ? "Check that the PostHog project secret API key is active and that its Transactional email scope is Write. Check that `endpoint` is the PostHog host of the project."
            : "Check the API key or binding of the driver, and check that the provider authorizes the sender.",
    },
    EMAIL_INVALID_MESSAGE: {
      why: ({ driver }: { driver: string }) => `The ${driver} Email driver rejected the message.`,
      fix: "Read `error.cause` for the field that is not valid, and correct the message. Do not retry the same message.",
    },
    EMAIL_NETWORK: {
      why: ({ driver, providerStatus }: DeliveryFailure) => driver === "resend" && typeof providerStatus === "number" && providerStatus >= 500 && providerStatus < 600
        ? `Resend returned HTTP ${providerStatus} during delivery.`
        : `The ${driver} Email driver lost contact with its provider.`,
      fix: ({ driver, canRetry }: DeliveryFailure) => !canRetry ? checkDelivery : driver === "resend" ? resendRetry : "Retry with backoff. Reuse the same idempotency key if set.",
    },
    EMAIL_PROVIDER_FAILED: {
      why: ({ driver }: { driver: string }) => `Email delivery through ${driver} failed.`,
      fix: "Read `error.cause` in server logs, and check the delivery logs of the provider.",
    },
    EMAIL_RATE_LIMITED: {
      why: ({ driver, quota }: DeliveryFailure) => quota === "daily" || quota === "monthly"
        ? `The ${driver} Email account reached its ${quota} quota.`
        : `The ${driver} Email provider rate limited the request.`,
      fix: ({ quota, canRetry }: DeliveryFailure) => quota
        ? "Wait for the quota to reset or increase the sending limit on the account."
        : canRetry ? "Retry later with backoff, for example from a Queue." : "Check the sending limits and delivery logs of the provider.",
    },
    EMAIL_TEMPLATE_RENDER_FAILED: {
      why: ({ template }: { template: string }) => `Email template "${template}" could not render with the \`data\` of this message.`,
      fix: "Read `error.cause` for the binding that failed. Pass a string, number, or boolean for each `{{ data.* }}` binding, and a string for each `:insert` binding.",
    },
    EMAIL_TIMEOUT: {
      why: ({ driver }: DeliveryFailure) => `Email delivery through ${driver} timed out.`,
      fix: ({ driver, canRetry }: DeliveryFailure) => !canRetry ? checkDelivery : driver === "resend" ? resendRetry : "Retry with the same message and the same idempotency key if set.",
    },

    // Operation errors.
    EMAIL_OUTBOX_DISABLED: {
      why: "The Email development outbox is disabled.",
      fix: "Remove `email.outbox: false` to capture messages in `vite dev`.",
    },
    EMAIL_OUTBOX_IN_BUILD: {
      why: "The Email outbox exists only in `vite dev`. Build output has no outbox.",
      fix: "Run the command against the `vite dev` server. With `driver: 'log'`, check the server log. If you use a provider, check its delivery logs.",
    },
    EMAIL_OUTBOX_MESSAGE_NOT_FOUND: {
      why: "Outbox message was not found. The outbox keeps only recent messages and a restart clears it.",
      fix: "Run `vitehub email outbox list` for the ids that the outbox holds.",
    },
    EMAIL_TEMPLATE_NOT_FOUND: {
      why: ({ available, roots, template }: { available: string, roots: string, template: string }) => `Email template "${template}" was not found in ${roots}. ${available ? `Templates: ${available}.` : "No templates were found."}`,
      fix: "Pass the path under server/emails without `.md` or `.vue`, for example `welcome` for `server/emails/welcome.md`. Files and folders that start with `_` are partials, not templates.",
    },
    EMAIL_TEMPLATE_SUBJECT_REQUIRED: {
      why: ({ template }: { template: string }) => `Email template "${template}" has no \`subject:\` frontmatter, and the message has no \`subject\`.`,
      fix: "Add `subject:` frontmatter to the template, or pass `subject` to `email.send()`.",
    },

    // Config errors.
    EMAIL_INVALID_DRIVER: {
      why: ({ problem }: { problem: EmailDriverProblem }) => driverProblems[problem],
      fix: ({ problem }: { problem: EmailDriverProblem }) => problem === "batchSize"
        ? "Set `batchSize` to an integer of 1 or more, or omit it to send all messages in one batch."
        : "Pass a driver from `@vite-hub/email/drivers/*`, or an object with a `name` and a `send()` function.",
    },
    EMAIL_NOT_CONFIGURED: {
      why: ({ detail, driver }: { detail?: string, driver?: string }) => driver === undefined
        ? "No Email provider is configured."
        : `The options of the ${driver} Email driver are not valid.${detail ? ` ${detail}` : ""}`,
      fix: ({ driver }: { driver?: string }) => `Set \`vitehub({ email: { driver, options } })\`, and check the driver options. Set a missing value, such as the API key, on the host.${driver === "posthog" ? " The PostHog `apiKey` is a project secret API key that starts with `phs_`, not the project token that starts with `phc_`." : ""} Read \`email.canSend\` to skip the send while it is not set.`,
    },

    // Build errors.
    EMAIL_DEVELOPMENT_CONFLICT: {
      why: "`email.development` sends through its own provider and records each message in the outbox.",
      fix: "Remove `remote: true` and `outbox: false` to use `email.development`. To send through the deployed provider, remove `email.development` and set `remote: true`.",
    },
    EMAIL_DRIVER_MODULE_NOT_FOUND: {
      why: ({ driver, file }: { driver: string, file: string }) => `\`email.driver\` is ${JSON.stringify(driver)}, but ${file} does not exist.`,
      fix: "Create the driver module, or fix the path. The path is relative to the project root, for example `email: { driver: './server/email-driver.ts' }`, and the module default-exports a function that returns an `EmailDriver`.",
    },
    EMAIL_DUPLICATE_TEMPLATE: {
      why: ({ name }: { name: string }) => `Two Email templates have the name ${JSON.stringify(name)}.`,
      fix: "Rename or remove one of the two template files under `server/emails`.",
    },
    EMAIL_HOST_UNSUPPORTED: {
      why: ({ driver }: { driver: "cloudflare" | "smtp" }) => driver === "cloudflare"
        ? "The \"cloudflare\" driver needs a Cloudflare host."
        : "The \"smtp\" driver opens TCP connections with nodemailer, and Cloudflare Workers cannot run it.",
      fix: ({ driver }: { driver: "cloudflare" | "smtp" }) => driver === "cloudflare"
        ? "Deploy to Cloudflare, or use the \"resend\" driver."
        : "On Cloudflare, use the \"cloudflare\" or \"resend\" driver, or a driver module that sends over HTTP.",
    },
    EMAIL_INVALID_OUTBOX: {
      why: ({ problem }: { problem: EmailOutboxProblem }) => outboxProblems[problem],
      fix: "Set `email.outbox` to `false`, or to `{ limit }`. To send `vite dev` email through the provider, set `email.remote: true`.",
    },
    EMAIL_INVALID_REMOTE: {
      why: "`email.remote` must be a boolean.",
      fix: "Set `email.remote: true` to send `vite dev` email through the provider, or remove it to keep dev sends in the outbox.",
    },
    EMAIL_INVALID_TEMPLATE: {
      why: ({ id }: { id: string }) => `The Email template import ${JSON.stringify(id)} is not valid.`,
      fix: "Import `#vitehub/emails/<name>`, where `<name>` is the path under `server/emails` without `.md` or `.vue`. Files and folders that start with `_` are partials, so they have no import.",
    },
    EMAIL_REMOTE_REQUIRED: {
      why: "`email.outbox` is `false`, so a `vite dev` send has no outbox to stay in.",
      fix: "Remove `outbox: false` to keep dev sends in the outbox, or set `email.remote: true` to send them through the provider.",
    },
    EMAIL_SECRET_DEFAULT: {
      why: ({ path }: { path: string }) => `The secret Email option ${path} has a default, and defaults are included in build output.`,
      fix: "Remove the default, and set the secret in the host environment.",
    },
    EMAIL_SMTP_NODEMAILER_MISSING: {
      why: "The \"smtp\" Email driver needs the `nodemailer` package, and it is not installed.",
      fix: "Install it in the app, for example `pnpm add nodemailer`.",
    },
    EMAIL_SYNC_OPTION_REQUIRED: {
      why: ({ path }: { path: string }) => `The Email option ${path} uses \`env.provider()\`, and Email resolves its options synchronously.`,
      fix: "Read the value with `env.source()`, for example `env({ secret: true, source: env.source('RESEND_API_KEY') })`.",
    },
    EMAIL_TEMPLATE_FRONTMATTER_INVALID: {
      why: ({ file, key, problem }: { file?: string, key: string, problem: EmailFrontmatterProblem }) =>
        `${file === undefined ? "" : `${file}: `}${frontmatterProblems[problem](key)}`,
      fix: "Keep only `subject:` in the frontmatter, as one string such as `subject: Welcome {{ data.user.name }}`.",
    },
    EMAIL_TEMPLATE_SYNTAX_INVALID: {
      why: ({ file }: { file: string }) => `The Email template ${file} cannot render with any \`data\`.`,
      fix: "Read `error.cause` for the binding or block to change, and fix the template file. A template reads each value as `{{ data.<name> }}`, outside inline code and code blocks.",
    },
    EMAIL_UNKNOWN_DRIVER: {
      why: ({ driver }: { driver: string }) => `The Email \`driver\` is ${driver}. It must be "resend", "posthog", "smtp", "cloudflare", "log", or the path of a driver module that starts with "./" or "../".`,
      fix: "Set `email: { driver: 'resend' }`, `email: { driver: 'posthog' }`, `email: { driver: 'smtp' }`, or `email: { driver: 'cloudflare' }`. Set `email: { driver: 'log' }` to print messages and send nothing. For another provider, write a driver module and set `email: { driver: './server/email-driver.ts' }`.",
    },
    EMAIL_VUE_MISSING: {
      why: ({ file }: { file: string }) => `The Email template ${file} is a Vue component, and the app cannot import \`vue\`.`,
      fix: "Install `vue` in the app, or write the template as Markdown (`.md`).",
    },
    EMAIL_VUE_PLUGIN_MISSING: {
      why: ({ file }: { file: string }) => `The Email template ${file} is a Vue component, and the Vite config has no \`@vitejs/plugin-vue\`.`,
      fix: "Install `@vitejs/plugin-vue` and add `vue()` to the Vite `plugins`, or write the template as Markdown (`.md`). Nuxt adds the plugin for you.",
    },

    // Tool errors.
    EMAIL_CLI_USAGE: {
      why: ({ problem }: { problem: string }) => problem,
      fix: "Run `vitehub email --help` to see the commands and options.",
    },
  },
})
