import { withBrowserTimeout } from "./internal/timeout.ts"
import type {
  BrowserClaimOptions,
  BrowserClient,
  BrowserControl,
  BrowserDefinition,
  BrowserController,
  BrowserFeatures,
  BrowserHandoffOptions,
  BrowserDriverSession,
  BrowserDriverOpenOptions,
  BrowserOpenOptions,
  BrowserSession,
  BrowserSessionInfo,
  BrowserSessionRef,
  BrowserSessionResult,
  BrowserSessionState,
  CreateBrowserOptions,
} from "./types.ts"
import { parseDuration } from "@vite-hub/runtime"
import type { Duration, Result, TraceEvent } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import {
  browserProviderError,
  browserSessionRefError,
  browserSessionStateError,
  settleBrowserSession,
} from "./errors.ts"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"
import { assertBrowserExtensions } from "./internal/extensions.ts"
import { createBrowserActions } from "./internal/browser-actions.ts"
import { runDefinition } from "./internal/definition-run.ts"
import { browserRunErrors } from "./run-errors.ts"

import type { CDPBrowserConnection } from "./internal/connections.ts"
import type { BrowserDefinitionInputArgs } from "./registry-types.ts"

export type { BrowserCapabilities, BrowserRequirement } from "./internal/capabilities.ts"
export type {
  BrowserActionErrorCode,
  BrowserClaimOptions,
  BrowserClient,
  BrowserControl,
  BrowserController,
  BrowserControllerContext,
  BrowserControllerLease,
  BrowserFeatures,
  BrowserHandoffOptions,
  BrowserIsolation,
  BrowserNetworkEnforcement,
  BrowserPublicNetwork,
  BrowserPolicy,
  BrowserDriver,
  BrowserDriverInfo,
  BrowserDriverOpenOptions,
  BrowserOpenOptions,
  BrowserDriverSession,
  BrowserExtensions,
  BrowserSession,
  BrowserSessionInfo,
  BrowserSessionErrorCode,
  BrowserSessionRef,
  BrowserSessionResult,
  BrowserSessionState,
  CreateBrowserOptions,
} from "./types.ts"
export type {
  BrowserAccessibilityNode,
  BrowserAction,
  BrowserActionInput,
  BrowserContentOptions,
  BrowserCookie,
  BrowserDefinition,
  BrowserDefinitionBrowser,
  BrowserDefinitionContext,
  BrowserDefinitionHandle,
  BrowserDefinitionRun,
  BrowserDefinitionRegistry,
  BrowserLocator,
  BrowserLocatorOptions,
  BrowserLocatorWaitOptions,
  BrowserPage,
  BrowserPageGotoOptions,
  BrowserPageWaitOptions,
  BrowserScrapeResult,
  BrowserSnapshot,
  BrowserPageOptions,
  BrowserPageSession,
  BrowserHandle,
  BrowserActionData,
  BrowserScreenshotOptions,
  BrowserViewport,
} from "./types.ts"

const defaultFeatures: Required<BrowserFeatures> = {
  extensions: false,
  liveHandoff: false,
}

interface HandoffRecord<TConnection> {
  audience: string
  cleanup?: Promise<void>
  expiresAt: number
  features: Required<BrowserFeatures>
  providerSession: BrowserDriverSession<TConnection>
  publicId: string
  timer: ReturnType<typeof setTimeout>
}

function randomId(prefix: string): string {
  const value = globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${prefix}_${value}`
}

function toDate(value: Date | string | undefined): Date | undefined {
  if (!value) return
  return new Date(typeof value === "string" ? value : Date.prototype.getTime.call(value))
}

function assertAudience(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw browserErrorDiagnostics.BROWSER_R0001({ message: "[vitehub:browser] Browser handoff audience must be a non-empty string." })
  }
}

function mergedFeatures(
  driver: BrowserFeatures,
  session: BrowserDriverSession["features"],
): Required<BrowserFeatures> {
  return { ...defaultFeatures, ...driver, ...session }
}

function traceEvent(name: string, attributes: Record<string, unknown>): TraceEvent {
  return {
    attributes,
    name,
    type: "lifecycle",
  }
}

async function releaseResource<TConnection>(record: {
  providerSession: BrowserDriverSession<TConnection>
}): Promise<void> {
  await record.providerSession.close()
}

class BrowserSessionImpl<TConnection> implements BrowserSession<TConnection> {
  readonly id: string
  private claimed: boolean
  private closePromise?: Promise<void>
  private closing = false
  private controller?: string
  private attaching = false
  private detaching = false
  private pendingControllerRelease?: { release: () => Promise<void>, complete: () => Promise<void> }
  private resourceReleased = false
  private lastControllerSupportsHandoff = true
  private state: BrowserSessionState = "released"

  constructor(
    private readonly owner: BrowserClientImpl<TConnection>,
    private readonly providerSession: BrowserDriverSession<TConnection>,
    private readonly features: Required<BrowserFeatures>,
    options: { claimed?: boolean, publicId?: string } = {},
  ) {
    this.claimed = options.claimed === true
    this.id = options.publicId || randomId("browser")
  }

  inspect(): BrowserSessionInfo {
    return {
      driver: this.owner.driver.name,
      expiresAt: toDate(this.providerSession.expiresAt),
      features: { ...this.features },
      id: this.id,
      ...(this.providerSession.networkEnforcement ? { networkEnforcement: this.providerSession.networkEnforcement } : {}),
      state: this.state,
    }
  }

  private assertState(action: string, expected: BrowserSessionState): void {
    if (this.state !== expected) throw browserSessionStateError(action, this.state)
  }

  attach<TClient>(controller: BrowserController<TClient, TConnection>): BrowserSessionResult<BrowserControl<TClient>> {
    return settleBrowserSession("attach a controller to the session", () => this.attachController(controller))
  }

  private async attachController<TClient>(
    controller: BrowserController<TClient, TConnection>,
  ): Promise<BrowserControl<TClient>> {
    this.assertState("attach a controller to", "released")
    if (this.attaching || this.closing) throw browserSessionStateError("attach a controller to", "controlled")
    if (this.claimed && !controller.features.attachExistingSession) {
      throw unsupportedOperation("BROWSER", this.owner.capabilities, "liveHandoff", `The ${controller.name} controller cannot attach to a claimed session.`)
    }

    this.attaching = true
    let releaseController: (() => Promise<void>) | undefined
    let releaseRollback: { release: () => Promise<void>, complete: () => Promise<void> } | undefined
    let releaseAttempted = false
    try {
      const attached = await controller.attach(this.providerSession.connection, {
        driver: this.owner.driver,
        sessionId: this.id,
      })
      let emitDetach = false
      let released = false
      let releasePromise: Promise<void> | undefined
      let tracedReleasePromise: Promise<void> | undefined
      let detachCompleted = false
      const releaseControl = async (): Promise<void> => {
        if (releasePromise) return await releasePromise
        if (released) return
        this.detaching = true
        const releasing = (async () => {
          await attached.release()
          released = true
          this.detaching = false
          if (this.state === "controlled") this.state = "released"
          this.controller = undefined
        })()
        releasePromise = releasing
        try {
          await releasing
        }
        finally {
          releasePromise = undefined
        }
      }
      releaseController = async () => {
        if (tracedReleasePromise) return await tracedReleasePromise
        if (released && (!emitDetach || detachCompleted)) return
        const releasing = (async () => {
          await releaseControl()
          if (emitDetach) {
            await this.owner.emit("browser.controller.detach", this, { controller: controller.name })
            detachCompleted = true
            if (this.pendingControllerRelease === releaseRollback) this.pendingControllerRelease = undefined
          }
        })()
        tracedReleasePromise = releasing
        try {
          await releasing
        }
        finally {
          tracedReleasePromise = undefined
        }
      }
      releaseRollback = { release: releaseControl, complete: releaseController }
      this.attaching = false
      if (this.closing || this.state !== "released") {
        releaseAttempted = true
        await withBrowserTimeout(releaseControl(), () => browserProviderError("browser", "release a late browser controller"))
        throw browserSessionStateError("attach a controller to", this.state)
      }
      this.state = "controlled"
      this.controller = controller.name
      this.lastControllerSupportsHandoff = controller.features.attachExistingSession
        && attached.preservesSessionOnRelease !== false
      const control = { client: attached.client, release: releaseController }
      emitDetach = true
      await this.owner.emit("browser.controller.attach", this, { controller: controller.name })
      return control
    }
    catch (error) {
      this.attaching = false
      const errors = [error]
      if (releaseController && !releaseAttempted) {
        this.pendingControllerRelease = releaseRollback
        try {
          await releaseController()
        }
        catch (releaseError) {
          errors.push(releaseError)
        }
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, "[vitehub:browser] Browser controller attachment failed and cleanup also failed.")
      }
      throw error
    }
  }

  handoff(options: BrowserHandoffOptions): BrowserSessionResult<BrowserSessionRef> {
    return settleBrowserSession("hand off the session", () => this.createRef(options))
  }

  private async createRef(options: BrowserHandoffOptions): Promise<BrowserSessionRef> {
    this.assertState("handoff", "released")
    if (this.attaching || this.closing) throw browserSessionStateError("handoff", "controlled")
    if (options?.mode !== "live") {
      throw browserErrorDiagnostics.BROWSER_R0002({ message: '[vitehub:browser] handoff({ mode }) currently requires "live".' })
    }
    assertAudience(options.audience)
    if (!this.features.liveHandoff) throw unsupportedOperation("BROWSER", this.owner.capabilities, "liveHandoff")
    if (!this.lastControllerSupportsHandoff) {
      throw unsupportedOperation("BROWSER", this.owner.capabilities, "liveHandoff", `The ${this.controller ?? "last"} controller does not keep the session open after it releases it.`)
    }

    const ref = this.owner.createHandoff({
      audience: options.audience,
      features: this.features,
      providerSession: this.providerSession,
      publicId: this.id,
      ttl: options.ttl,
    })
    this.state = "handed-off"
    try {
      await this.owner.emit("browser.session.handoff", this, {
        "browser.handoff.audience_bound": true,
        expiresAt: ref.expiresAt.toISOString(),
      })
    }
    catch (error) {
      if (this.owner.cancelHandoff(ref)) this.state = "released"
      throw error
    }
    return ref
  }

  async close(): Promise<void> {
    if (this.closePromise) return await this.closePromise
    if (this.state === "closed" && !this.pendingControllerRelease) return
    if (this.state === "handed-off") throw browserSessionStateError("close", this.state)
    if (this.state === "controlled" && !this.detaching) throw browserSessionStateError("close", this.state)
    this.closing = true
    const closing = (async () => {
      try {
        const rollback = this.pendingControllerRelease
        if (rollback) {
          await rollback.release()
        }
        if (!this.resourceReleased) {
          await releaseResource({ providerSession: this.providerSession })
          this.resourceReleased = true
        }
        this.state = "closed"
        await rollback?.complete()
      }
      finally {
        await this.owner.emit("browser.session.close", this)
      }
    })()
    this.closePromise = closing
    try {
      await closing
    }
    finally {
      this.closePromise = undefined
    }
  }

}

class BrowserClientImpl<TConnection> implements BrowserClient<TConnection> {
  readonly driver: CreateBrowserOptions<TConnection>["driver"]
  private readonly handoffs = new Map<string, HandoffRecord<TConnection>>()

  constructor(private readonly options: CreateBrowserOptions<TConnection>) {
    this.driver = options.driver
  }

  get capabilities() {
    return this.driver.capabilities
  }

  private assertCapabilities(idleTimeoutMs: number | undefined, require: BrowserDriverOpenOptions["require"] = []) {
    const capabilities = this.driver.capabilities
    if (idleTimeoutMs !== undefined && !capabilities.idleTimeout) throw unsupportedOperation("BROWSER", capabilities, "idleTimeout")
    const missing = require.find(requirement => !capabilities[requirement])
    if (missing) throw unsupportedOperation("BROWSER", capabilities, missing)
  }

  async emit(
    name: string,
    session: BrowserSessionImpl<TConnection>,
    attributes: Record<string, unknown> = {},
  ): Promise<void> {
    await this.options.trace?.(traceEvent(name, {
      ...attributes,
      "browser.provider": this.driver.name,
      "browser.session.id": session.id,
    }))
  }

  open(options: BrowserOpenOptions = {}): BrowserSessionResult<BrowserSession<TConnection>> {
    return settleBrowserSession("open a session", () => this.openSession(options))
  }

  async run<TInput, TResult>(
    this: BrowserClient<CDPBrowserConnection>,
    definition: BrowserDefinition<TInput, TResult>,
    ...[input]: BrowserDefinitionInputArgs<BrowserDefinition<TInput, TResult>>
  ): Promise<Result<Awaited<TResult>, "BROWSER_RUN_FAILED">> {
    const actions = createBrowserActions({ capabilities: this.capabilities, connect: async () => ({ client: this, kind: "page" }) })
    try {
      // SAFETY: the rest type makes `input` optional only when the input type of the Definition accepts `undefined`.
      return [undefined, await runDefinition(definition, input as TInput, {
        capabilities: this.capabilities,
        client: async () => this,
        content: (target, options) => options?.format === "markdown" ? actions.markdown(target) : actions.content(target),
      })]
    }
    catch (cause) {
      return [browserRunErrors.BROWSER_RUN_FAILED({ cause }), undefined]
    }
  }

  private async openSession(options: BrowserOpenOptions): Promise<BrowserSession<TConnection>> {
    const idleTimeout = options.idleTimeout ?? this.options.policy?.idleTimeout
    const idleTimeoutMs = idleTimeout === undefined ? undefined : parseDuration(idleTimeout, "idleTimeout")
    this.assertCapabilities(idleTimeoutMs, options.require)
    const { extensions, network, require, viewport } = options
    if (network === "public" && !this.capabilities.publicNetwork.includes("connections")) {
      const reason = this.capabilities.publicNetwork.includes("requests") ? "Request checks are only available on a Browser Definition page. Set `network: { access: \"public\", enforce: \"requests\" }` on the Definition and call `browser.open()` in its `run`." : undefined
      throw unsupportedOperation("BROWSER", this.capabilities, "publicNetwork", reason)
    }
    if (extensions !== undefined) assertBrowserExtensions(extensions)
    const loadExtensions = extensions !== undefined && extensions.paths.length > 0
    if (loadExtensions && !this.capabilities.extensions && extensions.required !== false) {
      throw unsupportedOperation("BROWSER", this.capabilities, "extensions", `The "${this.driver.name}" Browser driver cannot load Chromium extensions. Pass \`extensions: { required: false }\` to open without them.`)
    }
    const providerSession = await this.driver.open({
      ...(network ? { network } : {}),
      ...(require ? { require } : {}),
      ...(viewport ? { viewport } : {}),
      ...(loadExtensions && this.capabilities.extensions ? { extensions } : {}),
      idleTimeoutMs,
    })
    const features = mergedFeatures(this.driver.features, providerSession.features)
    features.extensions = loadExtensions && this.capabilities.extensions && providerSession.features?.extensions === true
    if (loadExtensions && extensions.required !== false && !features.extensions) {
      const error = unsupportedOperation("BROWSER", this.capabilities, "extensions", `The "${this.driver.name}" Browser driver did not confirm that all requested extensions loaded.`)
      try {
        await releaseResource({ providerSession })
      }
      catch (closeError) {
        throw new AggregateError([error, closeError], "[vitehub:browser] Browser extension loading failed and cleanup also failed.")
      }
      throw error
    }
    const session = new BrowserSessionImpl(this, providerSession, features)
    await this.emitAcquisition("browser.session.acquire", session, { providerSession })
    return session
  }

  createHandoff(input: Omit<HandoffRecord<TConnection>, "cleanup" | "expiresAt" | "timer"> & { ttl?: Duration }): BrowserSessionRef {
    const ttlInput = input.ttl ?? this.options.policy?.handoffTtl
    const ttl = ttlInput === undefined ? 60_000 : parseDuration(ttlInput, "ttl")
    if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 2_147_483_647) {
      throw browserErrorDiagnostics.BROWSER_R0003({ message: "[vitehub:browser] Browser handoff ttl must be greater than zero and no greater than 2147483647ms." })
    }
    const id = randomId("browser_ref")
    const expiresAt = Date.now() + ttl
    const record: HandoffRecord<TConnection> = {
      ...input,
      expiresAt,
      timer: setTimeout(() => {
        void this.expireHandoff(id, record)
      }, ttl),
    }
    if (typeof record.timer === "object" && "unref" in record.timer) record.timer.unref()
    this.handoffs.set(id, record)
    return Object.freeze({
      audience: input.audience,
      expiresAt: new Date(expiresAt),
      id,
    })
  }

  cancelHandoff(ref: BrowserSessionRef): boolean {
    const record = this.handoffs.get(ref.id)
    if (!record) return false
    this.handoffs.delete(ref.id)
    clearTimeout(record.timer)
    return true
  }

  claim(ref: BrowserSessionRef, options: BrowserClaimOptions): BrowserSessionResult<BrowserSession<TConnection>> {
    return settleBrowserSession("claim the session", () => this.claimSession(ref, options))
  }

  private async claimSession(ref: BrowserSessionRef, options: BrowserClaimOptions): Promise<BrowserSession<TConnection>> {
    assertAudience(options?.audience)
    const record = this.handoffs.get(ref?.id)
    if (!record) throw browserSessionRefError("unknown")
    if (record.expiresAt <= Date.now()) {
      await this.expireHandoff(ref.id, record)
      throw browserSessionRefError("expired")
    }
    this.handoffs.delete(ref.id)
    clearTimeout(record.timer)
    if (record.audience !== options.audience) {
      await releaseResource(record).catch(() => {})
      throw browserSessionRefError("audience")
    }
    const session = new BrowserSessionImpl(
      this,
      record.providerSession,
      record.features,
      { claimed: true, publicId: record.publicId },
    )
    await this.emitAcquisition("browser.session.claim", session, record, { "browser.handoff.audience_bound": true })
    return session
  }

  private async emitAcquisition(
    name: "browser.session.acquire" | "browser.session.claim",
    session: BrowserSessionImpl<TConnection>,
    resource: Pick<HandoffRecord<TConnection>, "providerSession">,
    attributes: Record<string, unknown> = {},
  ): Promise<void> {
    try {
      await this.emit(name, session, attributes)
    }
    catch (error) {
      try {
        await releaseResource(resource)
      }
      catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          "[vitehub:browser] Browser Session tracing failed and cleanup also failed.",
        )
      }
      throw error
    }
  }

  private expireHandoff(id: string, record: HandoffRecord<TConnection>): Promise<void> {
    if (this.handoffs.get(id) !== record) return Promise.resolve()
    if (record.cleanup) return record.cleanup
    record.cleanup = releaseResource(record)
      .then(() => {
        if (this.handoffs.get(id) === record) this.handoffs.delete(id)
      })
      .catch(() => {
        if (this.handoffs.get(id) !== record) return
        record.timer = setTimeout(() => void this.expireHandoff(id, record), 1_000)
        if (typeof record.timer === "object" && "unref" in record.timer) record.timer.unref()
      })
      .finally(() => {
        record.cleanup = undefined
      })
    return record.cleanup
  }
}

export function createBrowser<TConnection>(options: CreateBrowserOptions<TConnection>): BrowserClient<TConnection> {
  if (!options || typeof options !== "object" || !options.driver) {
    throw browserErrorDiagnostics.BROWSER_R0004({ message: "[vitehub:browser] createBrowser() requires a driver." })
  }
  return new BrowserClientImpl(options)
}
