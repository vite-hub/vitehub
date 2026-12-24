/**
 * The part of a session that a page may send to the browser: the session without its token, and the user. Pass it the
 * result of `useAuth(request).api.getSession()` in the loader of a page, and give the result to the Auth provider.
 */
export function browserSession<Session extends { session: object, user: object }>(session: Session | null): { session: Omit<Session["session"], "token">, user: Session["user"] } | null {
  if (!session) return null
  const safe: Record<string, unknown> = { ...session.session }
  delete safe.token
  // SAFETY: `safe` has every member of the session but `token`.
  return { session: safe as Omit<Session["session"], "token">, user: session.user }
}
