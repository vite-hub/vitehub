import { blobErrorDiagnostics } from "../error-diagnostics.ts"
export async function importOptionalPeer<T>(load: () => Promise<T>, id: string, driver: string, installId = id): Promise<T> {
  try {
    return await load()
  }
  catch (error) {
    if (isMissingPeerError(error, id)) {
      throw blobErrorDiagnostics.BLOB_DRIVER_PACKAGE_MISSING({ message: `The "${driver}" blob driver requires ${installId}. Install it with: pnpm add ${installId}` })
    }
    throw error
  }
}

export function isMissingPeerError(error: unknown, id: string): boolean {
  if (!(error instanceof Error)) return false
  return (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND"
    || (error as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND"
    || error.message.includes(`Cannot find package '${id}'`)
    || error.message.includes(`Cannot find module '${id}'`)
}
