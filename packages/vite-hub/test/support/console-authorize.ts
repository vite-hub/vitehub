import { fileURLToPath } from "node:url"

export default function authorizeConsole(): boolean {
  return true
}

export const hostManagedAuthorize: string = fileURLToPath(import.meta.url)

export const productionConsole: { authorize: string } = {
  authorize: hostManagedAuthorize,
}
