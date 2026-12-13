import { accountOf } from "../canonical.ts"

let identity: { account: string | null | undefined } = { account: undefined }

const provisionalPrefix = "user:"

function provisionalAccount(account: string): string {
  return `${provisionalPrefix}${account}`
}

function isProvisionalAccount(account: string | null): boolean {
  return account?.startsWith(provisionalPrefix) === true
}

/** The account of the user that `setSyncUser()` named, or `null`. */
function knownAccount(): string | null {
  return identity.account ? provisionalAccount(identity.account) : null
}

/** A new object for each identity transition, including a return to the same user. */
function syncIdentity() {
  return identity
}

function setKnownUser(userId: string | null): boolean {
  const account = userId === null ? null : accountOf(userId)
  if (identity.account === account) return false
  identity = { account }
  return true
}

export { isProvisionalAccount, knownAccount, provisionalAccount, setKnownUser, syncIdentity }
