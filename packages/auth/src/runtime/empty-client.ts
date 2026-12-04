import type { BetterAuthClientOptions } from "better-auth"
import type { AuthClientExtensionSource } from "../client-extension.ts"

/** The options of the default Auth client when the app has no `auth.client.ts`. */
const options: BetterAuthClientOptions | undefined = undefined

/** The parts of the client options, from the `auth.client.extend.ts` files. An app without parts exports none. */
export const extensions: readonly AuthClientExtensionSource[] | undefined = undefined

export default options
