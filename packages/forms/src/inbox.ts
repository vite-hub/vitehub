import { formsDiagnostics } from "./errors.ts"

import type {
  FormReservation,
  FormReservationResolveAction,
  FormsStore,
  FormStatus,
  FormSubmission,
  ListFormReservationsOptions,
  ListFormSubmissionsOptions,
  ResolveFormReservationOptions,
  ResolveFormReservationResult,
} from "./types.ts"

type Result<T> = Promise<[Error, undefined] | [undefined, T]>

/** Operator inspection and recovery of stuck pending reservations, returning `[error, data]`. */
export interface FormsReservationsInbox {
  list(options?: Omit<ListFormReservationsOptions, "now">): Result<FormReservation[]>
  resolve(id: string, options: Omit<ResolveFormReservationOptions, "now">): Result<ResolveFormReservationResult>
}

/** What server code, the Console, and MCP tools do with submissions. Each call returns `[error, data]`. */
export interface FormsInbox {
  /** Newest first. */
  list(options?: ListFormSubmissionsOptions): Result<FormSubmission[]>
  get(id: string): Result<FormSubmission>
  /** Marks a submission `open`, `done`, or `spam`. */
  setStatus(id: string, status: FormStatus): Result<FormSubmission>
  /** Lists and conditionally resolves stuck pending reservations. */
  reservations: FormsReservationsInbox
}

const statuses: readonly FormStatus[] = ["open", "done", "spam"]
const reservationActions: readonly FormReservationResolveAction[] = ["release", "commit"]

async function attempt<T>(run: () => Promise<T>): Result<T> {
  try {
    return [undefined, await run()]
  }
  catch (error) {
    return [error instanceof Error ? error : new Error(String(error)), undefined]
  }
}

/** The inbox of a store. */
export function createFormsInbox(store: FormsStore, now: () => number = Date.now): FormsInbox {
  const missing = (id: string) => formsDiagnostics.FORMS_R0002({ message: `[vitehub] No form submission has the id ${JSON.stringify(id)}.` })
  const reservations = () => {
    if (!store.reservations) throw formsDiagnostics.FORMS_RESERVATION_RECOVERY_UNSUPPORTED()
    return store.reservations
  }
  return {
    list: options => attempt(() => store.list(options)),
    get: id => attempt(async () => {
      const submission = await store.get(id)
      if (!submission) throw missing(id)
      return submission
    }),
    setStatus: (id, status) => attempt(async () => {
      if (!statuses.includes(status)) throw formsDiagnostics.FORMS_SUBMISSION_STATUS_INVALID({ status: JSON.stringify(status) })
      const submission = await store.setStatus(id, status, now())
      if (!submission) throw missing(id)
      return submission
    }),
    reservations: {
      list: options => attempt(() => reservations().list({ ...options, now: now() })),
      resolve: (id, options) => attempt(async () => {
        if (!reservationActions.includes(options.action)) {
          throw formsDiagnostics.FORMS_RESERVATION_ACTION_INVALID({ action: JSON.stringify(options.action) })
        }
        return await reservations().resolve(id, { ...options, now: now() })
      }),
    },
  }
}
