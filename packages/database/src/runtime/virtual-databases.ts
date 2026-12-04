import { fallbackDatabasesMarker } from "./shared-runtime.ts"

const databases = Object.defineProperty({}, fallbackDatabasesMarker, { value: true })

export { databases }
export default databases
