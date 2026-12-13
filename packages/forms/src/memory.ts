import type {
  FormReservation,
  FormReservationPhase,
  FormsStoreWithReservations,
  FormSubmission,
  ListFormReservationsOptions,
  ResolveFormReservationOptions,
  ResolveFormReservationResult,
} from "./types.ts"

interface MemoryPendingReservation {
  submission: FormSubmission
  phase: FormReservationPhase
  revision: string
}

/** Submissions in memory, for tests and for a dev server without a Database. They go away when the process stops. */
export function createMemoryFormsStore(): FormsStoreWithReservations {
  const rows = new Map<string, FormSubmission>()
  const pending = new Map<string, MemoryPendingReservation>()
  const copy = (submission: FormSubmission): FormSubmission => structuredClone(submission)
  return {
    async insert(submission) {
      if (rows.has(submission.id) || pending.has(submission.id)) return false
      rows.set(submission.id, copy(submission))
      return true
    },
    async insertWith(submission, beforeInsert) {
      const { id } = submission
      if (rows.has(id) || pending.has(id)) return false
      const entry: MemoryPendingReservation = {
        submission: copy({ ...submission, id }),
        phase: "reserved",
        revision: crypto.randomUUID(),
      }
      pending.set(id, entry)
      try {
        if (!await beforeInsert()) return false
        if (pending.get(id) !== entry) return false
        rows.set(id, copy({ ...submission, id }))
        return true
      }
      finally {
        if (pending.get(id) === entry) pending.delete(id)
      }
    },
    async list(options = {}) {
      const limit = Math.min(Math.max(options.limit ?? 100, 1), 500)
      const { before } = options
      return [...rows.values()]
        .filter(row => !options.form || row.form === options.form)
        .filter(row => !options.status || row.status === options.status)
        .filter(row => !before || row.createdAt < before.createdAt || (row.createdAt === before.createdAt && row.id < before.id))
        .sort((left, right) => right.createdAt - left.createdAt || (right.id > left.id ? 1 : -1))
        .slice(0, limit)
        .map(copy)
    },
    async get(id) {
      const row = rows.get(id)
      return row ? copy(row) : undefined
    },
    async setStatus(id, status, now) {
      const row = rows.get(id)
      if (!row) return undefined
      row.status = status
      row.updatedAt = now
      return copy(row)
    },
    async deleteUser(userId) {
      for (const [id, row] of rows) if (row.user?.id === userId) rows.delete(id)
      for (const [id, entry] of pending) if (entry.submission.user?.id === userId) pending.delete(id)
    },
    reservations: {
      async list(options: ListFormReservationsOptions = {}): Promise<FormReservation[]> {
        const now = options.now ?? Date.now()
        const limit = Math.min(Math.max(options.limit ?? 100, 1), 500)
        const minAgeMs = options.minAgeMs !== undefined ? Math.max(0, options.minAgeMs) : undefined
        return [...pending.values()]
          .filter(entry => !options.form || entry.submission.form === options.form)
          .map(entry => ({
            id: entry.submission.id,
            form: entry.submission.form,
            phase: entry.phase,
            ageMs: Math.max(0, now - entry.submission.createdAt),
            revision: entry.revision,
            createdAt: entry.submission.createdAt,
            updatedAt: entry.submission.updatedAt,
          }))
          .filter(entry => minAgeMs === undefined || entry.ageMs >= minAgeMs)
          .sort((left, right) => left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1))
          .slice(0, limit)
      },
      async resolve(id: string, options: ResolveFormReservationOptions): Promise<ResolveFormReservationResult> {
        const entry = pending.get(id)
        if (!entry) return { resolved: false, reason: "not_found" }
        if (entry.revision !== options.expectedRevision) return { resolved: false, reason: "revision_mismatch" }
        pending.delete(id)
        if (options.action === "release") return { resolved: true, action: "release", id }
        const now = options.now ?? Date.now()
        const submission = copy({ ...entry.submission, status: "open", updatedAt: now })
        rows.set(id, submission)
        return { resolved: true, action: "commit", id, submission: copy(submission) }
      },
    },
  }
}
