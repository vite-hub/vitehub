import { createReport } from "my-bad"

import type { ErrorReport } from "my-bad"

export { renderAnsi, renderPage, serializeReport } from "my-bad"

/**
 * Build the dev error report of a thrown error with `my-bad`. A ViteHub error is named after its code, so the report
 * heads with the code, shows `why` as the message and `fix` as the hint, and links the docs. The browser page, the
 * terminal text, and the `report` field of the dev JSON answer all render this one report.
 */
export function createErrorReport(error: unknown, options: { cwd: string }): Promise<ErrorReport> {
  return createReport(error, { cwd: options.cwd })
}
