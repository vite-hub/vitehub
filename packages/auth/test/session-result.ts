export function returnHeaders<TInput>(getSession: (input: TInput) => unknown): (input: TInput) => Promise<{ headers: Headers, response: unknown }> {
  return async input => ({ headers: new Headers(), response: await getSession(input) })
}
