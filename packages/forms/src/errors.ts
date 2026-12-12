import { defineDiagnostics } from "nostics"

import type { Diagnostic } from "nostics"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const formsDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/forms/diagnostics",
  codes: {
    FORMS_C0001: { ...dynamicError, fix: "Change the `defineForm()` option that the message names, and make each file of `server/forms/` default-export `defineForm({ schema })`." },
    FORMS_B0001: { ...dynamicError, fix: "Rename the file of `server/forms/` that the message names to lowercase letters, digits, and dashes, such as `contact.ts`, and keep one file for each form name." },
    FORMS_B0002: {
      ...dynamicError,
      fix: "Enable database in vitehub(), or set store: false with notify or onSubmit in every form that does not need stored submissions.",
    },
    FORMS_FIELD_NOT_DRAWABLE: {
      why: ({ field, found, surface, takes }: { field: string, found: string, surface: string, takes: string }) => `${field ? `The field \`${field}\`` : "The form schema"} is ${found}. ${surface} takes ${takes}.`,
      fix: "Keep the form flat: one field for each text, number, true or false, or choice. Move nested data to its own form, or join it into one text field.",
    },
    FORMS_R0001: { ...dynamicError, fix: "Read `error.cause` for the Database error, and check that the Database of the forms is reachable. When the cause names a missing column, apply the Forms tables with `vitehub database generate` and `vitehub database migrate`." },
    FORMS_R0002: { ...dynamicError, fix: "Pass the id of a form submission that the inbox lists." },
    // Named errors.
    FORMS_AUTOFORM_SCHEMA_INVALID: {
      why: "[vitehub] AutoForm needs a Valibot object schema, such as v.object({ message: v.string() }).",
      fix: "Pass AutoForm the Valibot `v.object({ ... })` schema of the form, with one entry for each field.",
    },
    FORMS_DATABASE_MISSING: {
      why: ({ database }: { database?: string }) => `[vitehub] Forms has no Database${database ? ` named ${JSON.stringify(database)}` : ""}.`,
      fix: "Enable `vitehub({ database: true })` and add the Database that the forms name, or set `store: false` in forms that do not need stored submissions.",
    },
    FORMS_NOT_INSTALLED: {
      why: "[vitehub] The app has no forms. Add server/forms/<name>.ts with defineForm().",
      fix: "Add `server/forms/<name>.ts` that default-exports `defineForm({ ... })`, then build or start the app again.",
    },
    FORMS_RESERVATION_ACTION_INVALID: {
      why: ({ action }: { action: string }) => `[vitehub] A form reservation action is release or commit, not ${action}.`,
      fix: "Pass `reservations.resolve()` an action of `release` or `commit`.",
    },
    FORMS_RESERVATION_RECOVERY_UNSUPPORTED: {
      why: "[vitehub] This Forms store does not support reservation recovery.",
      fix: "Use a built-in Forms store or implement `reservations.list()` and `reservations.resolve()` on the custom store.",
    },
    FORMS_SUBMISSION_STATUS_INVALID: {
      why: ({ status }: { status: string }) => `[vitehub] A form submission status is open, done, or spam, not ${status}.`,
      fix: "Pass `setStatus()` one of `open`, `done`, or `spam`.",
    },
    FORMS_SUBMIT_ANSWER_INVALID: {
      why: "[vitehub] onSubmit must return a JSON object.",
      fix: "Return a plain object of strings, finite numbers, booleans, null, arrays, and plain objects from `onSubmit`, or return a `Response`.",
    },
    FORMS_TABLES_MISSING: {
      why: ({ action }: { action: string }) => `[vitehub] Forms could not ${action}: the Database has no \`vitehub_form_submissions\` table.`,
      fix: "Run `vitehub database generate` to add the Forms tables to your migrations, then `vitehub database migrate` to apply them. Restart the dev server.",
    },
  },
})

/** An error of the Forms catalog, such as `FORMS_TABLES_MISSING` from the store. */
export function isFormsDiagnostic(error: unknown): error is Diagnostic {
  return formsDiagnostics.is(error)
}
