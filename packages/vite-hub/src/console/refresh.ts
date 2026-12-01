export function serializeConsoleRefresh<Result>(refresh: () => Promise<Result>): () => Promise<Result> {
  let queue: Promise<unknown> = Promise.resolve()

  return () => {
    const result = queue.then(refresh)
    queue = result.catch(() => {})
    return result
  }
}
