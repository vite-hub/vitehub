/**
 * A draft in a standalone frame has no persistent outbox. Give each submission one key, even if the answer
 * is lost. Keep this factory self-contained so a host can embed it in the frame.
 */
export function createCommentSubmission(newId: () => string) {
  let draft: { parts: unknown[], id: string } | undefined

  function requestId(...parts: unknown[]) {
    const previous = draft
    if (previous && parts.length === previous.parts.length && parts.every((value, i) => value === previous.parts[i])) return previous.id
    draft = { parts, id: newId() }
    return draft.id
  }

  function reset() {
    draft = undefined
  }

  async function send(options: {
    signal: AbortSignal
    post: () => Promise<Response>
    /** Return the receipt, null if missing, or undefined if the read failed. */
    lookup: () => Promise<Response | null | undefined>
    waiting: () => void
    current: () => boolean
  }): Promise<Response | undefined> {
    const { signal, post, lookup, waiting, current } = options
    const until = Date.now() + 120_000
    let write = true
    for (let delay = 2000; current() && !signal.aborted && Date.now() <= until; delay = Math.min(delay * 2, 15_000)) {
      if (write) {
        const response = await post().catch(() => undefined)
        if (response && ![502, 503, 504].includes(response.status)) return response
      }
      if (!current() || signal.aborted || Date.now() + delay > until) return
      waiting()
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer)
          signal.removeEventListener("abort", finish)
          resolve()
        }
        const timer = setTimeout(finish, delay)
        signal.addEventListener("abort", finish, { once: true })
      })
      if (!current() || signal.aborted || Date.now() > until) return
      const receipt = await lookup()
      if (receipt) return receipt
      write = receipt === null
    }
  }

  return { requestId, reset, send }
}
