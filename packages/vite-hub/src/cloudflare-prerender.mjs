export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
  }
}

export class EmailMessage {
  constructor(from, to, raw) {
    this.from = from
    this.to = to
    this.raw = raw
  }
}

export class WorkerEntrypoint {
  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
  }
}

export class WorkflowEntrypoint {
  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
  }
}

export const env = {}
export class RpcTarget {}
const workerExports = {}
export { workerExports as exports }
export const waitUntil = () => {}
