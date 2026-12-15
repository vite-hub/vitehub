export function isVerifiedConsoleOwner(role: string | undefined, emailVerified: unknown): boolean {
  return emailVerified === true && Boolean(role?.split(",").includes("owner"))
}
