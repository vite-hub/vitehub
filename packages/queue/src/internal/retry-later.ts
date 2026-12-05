/** What `job.retry()` asks for: run the job again after `delaySeconds`, with no error. Providers check it with `instanceof`. */
export class QueueRetryLater {
  readonly delaySeconds: number

  constructor(delaySeconds: number) {
    this.delaySeconds = delaySeconds
  }
}
