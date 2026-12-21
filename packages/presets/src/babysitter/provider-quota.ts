import { setTimeout as delay } from "node:timers/promises";
import { errorCauses } from "./transient.ts";
import { RateLimitedError } from "@vite-hub/forge";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";

/** Inbox metadata that keeps quota breakers durable across restarts. */
export interface QuotaStore {
  metaNumber(key: string): Promise<number | undefined>;
  setMeta(key: string, value: unknown): Promise<void>;
}

export const providerBlockedKey = "provider-quota-blocked-until";
const providerRecoveredKey = "provider-quota-recovered-through";
export const providerStrikesKey = "provider-quota-strikes";
export const forgeBlockedKey = "forge-quota-blocked-until";

/** The longest provider or forge cooldown. */
export const maxQuotaCooldownMs: number = 60 * 60_000;
const strikeRecoveryMs = 30 * 60_000;

interface ProviderPass {
  owner: string;
  signal: AbortSignal;
  ownerLimit: number;
  cap: number;
  retries: number;
  retryDelayMs: number;
}

export interface ProviderQuota {
  readonly active: number;
  readonly probing: boolean;
  readonly waiting: ReadonlySet<string>;
  /** A closed window or another recovery probe leaves this owner queued without a model pass. */
  run<T>(pass: ProviderPass, start: () => Promise<T>): Promise<{ output: T } | undefined>;
  /** End of the current model cooldown, or 0. */
  blockedUntil(): Promise<number>;
  strikes(): Promise<number>;
  /**
   * Opens a cooldown of `cooldownMs × 2^(strikes - 1)`, capped at one hour. Passes that fail
   * together escalate it once: a call during an open cooldown changes nothing.
   */
  block(): Promise<void>;
  /** A model pass succeeded. It removes one strike when the last cooldown ended 30 minutes ago. */
  succeeded(): Promise<void>;
  /** Concurrent model passes after rate limits: halved per strike, never below two, never above `cap`. */
  modelLimit(ownerLimit: number, cap: number): Promise<number>;
}

/**
 * One process host owns the slots for its inbox. The next pass after a cooldown tests both
 * models' shared quota. Its deadline identifies the window, so an earlier pass cannot reopen it.
 * Only slot reservations and quota changes are serialized. Merges and provider calls stay concurrent.
 */
export function createProviderQuota(store: QuotaStore, cooldownMs: number, now: () => number = () => Date.now()): ProviderQuota {
  const maxStrikes = Math.max(1, Math.ceil(Math.log2(maxQuotaCooldownMs / Math.max(1, cooldownMs))) + 1);
  const blockedUntil = async () => await store.metaNumber(providerBlockedKey) ?? 0;
  const strikes = async () => await store.metaNumber(providerStrikesKey) ?? 0;
  let active = 0;
  let probing = false;
  const waiting = new Set<string>();
  const waiters = new Set<() => void>();
  let tail: Promise<unknown> = Promise.resolve();
  const serialized = <T>(work: () => Promise<T>) => {
    const next = tail.then(work, work);
    tail = next;
    return next;
  };
  const block = () => serialized(async () => {
    if (await blockedUntil() > now()) return;
    const next = Math.min(await strikes() + 1, maxStrikes);
    await store.setMeta(providerStrikesKey, next);
    await store.setMeta(providerBlockedKey, now() + Math.min(cooldownMs * 2 ** (next - 1), maxQuotaCooldownMs));
  });
  const succeeded = (slot?: { until: number; probe: boolean }) => serialized(async () => {
    const until = await blockedUntil();
    if (slot && slot.until !== until) return;
    if (slot?.probe) await store.setMeta(providerRecoveredKey, until);
    const current = await strikes();
    if (current > 0 && now() - until > strikeRecoveryMs) await store.setMeta(providerStrikesKey, current - 1);
  });
  const modelLimit = async (ownerLimit: number, cap: number) => {
    const strikeCount = await strikes();
    return Math.min(cap, Math.max(Math.min(2, ownerLimit), Math.floor(ownerLimit / 2 ** strikeCount)));
  };
  const reserve = ({ owner, signal, ownerLimit, cap }: ProviderPass) => serialized(async () => {
    const until = await blockedUntil();
    if (until > now() || probing) return;
    const probe = until > 0 && (await store.metaNumber(providerRecoveredKey) ?? 0) < until;
    const limit = await modelLimit(ownerLimit, cap);
    signal.throwIfAborted();
    if (active < limit) {
      active++;
      probing = probe;
      return { until, probe };
    }
    const ready = new Promise<void>((resolve, reject) => {
      const wake = () => { signal.removeEventListener("abort", abort); resolve(); };
      const abort = () => { waiters.delete(wake); reject(signal.reason); };
      waiting.add(owner);
      waiters.add(wake);
      signal.addEventListener("abort", abort, { once: true });
    }).finally(() => waiting.delete(owner));
    return { ready };
  });
  return {
    blockedUntil, strikes, block, succeeded, modelLimit, waiting,
    get active() { return active; },
    get probing() { return probing; },
    async run(pass, start) {
      let limited: unknown;
      for (let attempt = 0; ; attempt++) {
        let slot = await reserve(pass);
        while (slot?.ready) {
          await slot.ready;
          slot = await reserve(pass);
        }
        if (!slot) {
          if (limited) throw limited;
          return;
        }
        try {
          pass.signal.throwIfAborted();
          const output = await start();
          if (!pass.signal.aborted) await succeeded(slot);
          return { output };
        } catch (error) {
          if (!isProviderRateLimit(error)) throw error;
          limited = error;
          if (slot.probe || attempt >= pass.retries) {
            await block();
            throw error;
          }
        } finally {
          active--;
          if (slot.probe) probing = false;
          for (const wake of waiters) wake();
          waiters.clear();
        }
        await delay(pass.retryDelayMs, undefined, { signal: pass.signal });
      }
    },
  };
}

export function isProviderRateLimit(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") return false;
  return errorCauses(error).some(candidate => candidate instanceof RateLimitedError ||
    isRuntimeRecord(candidate) && candidate.code === "AGENT_R0726"
      && hasRuntimeType(candidate.message, "string")
      && /\b429\b|too many requests|rate limit|\busage limit\b/i.test(candidate.message));
}

export function isProviderFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") return false;
  return isProviderRateLimit(error) || errorCauses(error).some(candidate =>
    isRuntimeRecord(candidate) && hasRuntimeType(candidate.message, "string")
      && /stream disconnected before completion|stream closed before response\.completed/i.test(candidate.message));
}

export function isProviderInfrastructureError(error: unknown): boolean {
  return errorCauses(error).some(candidate => candidate instanceof Error && (
    /^Codex (initialize|thread\/start) timed out$/.test(candidate.message)
    || candidate.message === "[vitehub] Provider Agent Driver cleanup failed."
    || "code" in candidate && (candidate.code === "PROVIDER_LAUNCH_FAILED" || candidate.code === "HOST_RESTARTED")
  ));
}

/** A GitHub rate limit stops every forge request for a while. */
export interface ForgeQuota {
  blockedUntil(): Promise<number>;
  /**
   * Blocks until `resetAt`, GitHub's `x-ratelimit-reset` or `retry-after`, when it is within an hour.
   * Otherwise starts at five minutes and doubles for repeated blocks. Leaves an active block unchanged.
   */
  block(resetAt?: number): Promise<number>;
}

const forgeStrikesKey = "forge-quota-strikes";
const forgeLastBlockKey = "forge-quota-last-block";
const firstForgeCooldownMs = 5 * 60_000;
const forgeRepeatMs = 2 * 60 * 60_000;
const maxForgeStrikes = Math.ceil(Math.log2(maxQuotaCooldownMs / firstForgeCooldownMs)) + 1;

/**
 * The error does not say when the limit resets, and a secondary limit lifts within minutes. A block
 * lasts five minutes and doubles while blocks repeat within two hours, up to an hour, so an
 * exhausted hourly quota still waits out its reset. An error during a block leaves the block as it is.
 */
export function createForgeQuota(store: QuotaStore, now: () => number = Date.now): ForgeQuota {
  const blockedUntil = async () => await store.metaNumber(forgeBlockedKey) ?? 0;
  return {
    blockedUntil,
    async block(resetAt) {
      const at = now();
      const current = await blockedUntil();
      if (current > at) return current;
      const repeated = at - (await store.metaNumber(forgeLastBlockKey) ?? 0) < forgeRepeatMs;
      const strikes = repeated ? Math.min((await store.metaNumber(forgeStrikesKey) ?? 0) + 1, maxForgeStrikes) : 1;
      const escalated = at + Math.min(firstForgeCooldownMs * 2 ** (strikes - 1), maxQuotaCooldownMs);
      const until = Math.max(current, resetAt !== undefined && resetAt > at && resetAt < at + maxQuotaCooldownMs ? resetAt : escalated);
      await store.setMeta(forgeStrikesKey, strikes);
      await store.setMeta(forgeLastBlockKey, at);
      await store.setMeta(forgeBlockedKey, until);
      return until;
    },
  };
}
