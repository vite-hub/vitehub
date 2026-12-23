/**
 * The `quotas` object of `vite-hub/quotas`. The generated Nitro plugin of a ViteHub app calls `installQuotas()` with the
 * default export of `server/quotas.ts` at startup. The object reads the installed engine from a process slot, so each
 * copy of this module in one process (Vite and Node in Nuxt dev) finds the same engine.
 */
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"

import { isQuotasDefinition } from "./define.ts"
import { quotasDiagnostics } from "./errors.ts"
import { abortedBy, createQuotas, deleteQuotaSubject } from "./quotas.ts"
import { quotasTableNames } from "./table-names.ts"

import type { CreateQuotasOptions, QuotasDatabase } from "./quotas.ts"
import type { Quotas, QuotasDefinition } from "./types.ts"

/** `useDatabase()` of `vite-hub/database`, as the generated plugin passes it. */
export type QuotasUseDatabase = (name?: string) => { db: QuotasDatabase }

export interface InstallQuotasOptions {
  useDatabase: QuotasUseDatabase
  afterBatchCommit?: CreateQuotasOptions["afterBatchCommit"]
}

/** The definition and engine of the running app, for operations and the Console. */
export interface InstalledQuotas {
  definition: QuotasDefinition
  quotas: Quotas
}

const installedKey = Symbol.for("vitehub.quotas.installed")

export function installedQuotas(): InstalledQuotas | undefined {
  const value: unknown = Reflect.get(globalThis, installedKey)
  // SAFETY: only installQuotas() writes this process slot.
  return value === undefined ? undefined : value as InstalledQuotas
}

export function installQuotas(definition: unknown, options: InstallQuotasOptions): { registerUserData: (app: unknown) => void } {
  if (!isQuotasDefinition(definition)) throw quotasDiagnostics.QUOTAS_FILE_INVALID({ message: "[vitehub] server/quotas.ts must default-export defineQuotas({ meters, plans, plan })." })
  const db = () => {
    try {
      return options.useDatabase().db
    }
    catch (cause) {
      throw quotasDiagnostics.QUOTAS_DATABASE_MISSING({ cause })
    }
  }
  const engine = createQuotas(definition, { db, ...(options.afterBatchCommit ? { afterBatchCommit: options.afterBatchCommit } : {}) })
  Reflect.set(globalThis, installedKey, { definition, quotas: engine } satisfies InstalledQuotas)
  return {
    registerUserData(app) {
      registerViteHubUserData(app, { owner: "quotas", tables: Object.values(quotasTableNames), delete: userId => deleteQuotaSubject(db(), userId) })
    },
  }
}

function engine(): Quotas {
  const installed = installedQuotas()
  if (!installed) throw quotasDiagnostics.QUOTAS_NOT_INSTALLED()
  return installed.quotas
}

/** Plan limits of the app, from `server/quotas.ts`. */
export const quotas: Quotas = {
  reserve: (subject, amounts, options) => engine().reserve(subject, amounts, options),
  record: (subject, amounts) => engine().record(subject, amounts),
  read: subject => engine().read(subject),
  list: options => engine().list(options),
  reset: (subject, meter) => engine().reset(subject, meter),
  aborted: abortedBy,
}
