/** Keeps input order and runs at most `limit` calls at once. After a failure, starts no more calls and waits for the active ones before rejecting. */
export async function mapWithLimit<TItem, TResult>(items: readonly TItem[], limit: number, run: (item: TItem, index: number) => Promise<TResult>): Promise<TResult[]> {
  const results: TResult[] = Array.from({ length: items.length })
  let next = 0
  let firstFailure: { error: unknown } | undefined
  async function worker(): Promise<void> {
    try {
      while (!firstFailure && next < items.length) {
        const index = next++
        results[index] = await run(items[index]!, index)
      }
    }
    catch (error) {
      firstFailure ??= { error }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (firstFailure) throw firstFailure.error
  return results
}
