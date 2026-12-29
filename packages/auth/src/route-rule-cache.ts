import type { normalizeRouteRules } from "h3/rules"

/** The route rules of `nitro.options.routeRules`. */
export type RouteRules = Parameters<typeof normalizeRouteRules>[0]

/** A route rule that caches a guarded pattern. */
export interface CachingRouteRule {
  /** The route rule key, as the config writes it. */
  key: string
  /** The rule that caches: `cache` (Nitro stores `swr` as `cache`), `isr`, `prerender`, or `static`. */
  name: string
  /** The request method that the rule caches. */
  method: string
}

/** A route rule, with the rou3 pattern of its key. */
export interface RouteRuleEntry {
  key: string
  /** The method of the rule key, or an empty string for a rule on every method. */
  method: string
  pattern: string
  rules: Record<string, unknown>
}

/** What the finder checks on a guarded pattern. */
export interface CachingRouteRuleQuery {
  /** The request methods. The default is GET and HEAD. */
  methods?: readonly string[]
  /** The rules that cache. The default is `cachingRuleNames`. */
  names?: readonly string[]
  /**
   * Returns true when a rule that caches keeps no guarded response, for example because the server does not render
   * the guarded paths of the rule. `applied` holds the route rules of the request method, in the order of the config.
   */
  exempt?: (entry: RouteRuleEntry, applied: readonly RouteRuleEntry[], name: string) => boolean
}

/** Route rules that keep one response and serve it to many visitors. */
export const cachingRuleNames: readonly string[] = ["cache", "isr", "prerender", "static"]

/** Nitro caches and prerenders only GET and HEAD requests. */
export const cachedMethods: readonly string[] = ["GET", "HEAD"]

/** On one pattern, h3 merges the rules for every method first, then GET rules, then HEAD rules. */
export const methodOrder: readonly string[] = ["", "GET", "HEAD"]

function appliesTo(entry: RouteRuleEntry, method: string): boolean {
  return !entry.method || entry.method === method || (method === "HEAD" && entry.method === "GET")
}

const noDefaultCachingFinders = new WeakSet<(...args: never[]) => unknown>()

/** Whether `finder` has any rule enabling one of `cachingRuleNames`. */
export function hasCachingRouteRules(finder: (guarded: string, query?: CachingRouteRuleQuery) => CachingRouteRule | undefined): boolean {
  return !noDefaultCachingFinders.has(finder)
}

interface CachingRuleCandidate {
  entry: RouteRuleEntry
  order: number
  subsetOffs: readonly RouteRuleEntry[]
}

interface CandidateBucket {
  all: readonly CachingRuleCandidate[]
  byFirstSegment: ReadonlyMap<string, readonly CachingRuleCandidate[]>
  wildcards: readonly CachingRuleCandidate[]
}

const dynamicSegmentPattern = /[\\:*?+()[\]{}|^$]/

/** Returns the literal first path segment when a rou3 pattern can only match paths starting with it. */
export function staticFirstSegment(pattern: string): string | undefined {
  if (!pattern.startsWith("/")) return undefined
  const slash = pattern.indexOf("/", 1)
  const segment = slash === -1 ? pattern.slice(1) : pattern.slice(1, slash)
  if (!segment || dynamicSegmentPattern.test(segment)) return undefined
  return segment
}

/** Returns true when two rou3 patterns diverge on a literal leading segment before any dynamic syntax. */
export function staticPrefixDisjoint(left: string, right: string): boolean {
  if (!left.startsWith("/") || !right.startsWith("/")) return false
  let leftStart = 1
  let rightStart = 1
  while (leftStart < left.length && rightStart < right.length) {
    const leftSlash = left.indexOf("/", leftStart)
    const rightSlash = right.indexOf("/", rightStart)
    const leftEnd = leftSlash === -1 ? left.length : leftSlash
    const rightEnd = rightSlash === -1 ? right.length : rightSlash
    const leftSeg = left.slice(leftStart, leftEnd)
    const rightSeg = right.slice(rightStart, rightEnd)
    if (!leftSeg || !rightSeg || dynamicSegmentPattern.test(leftSeg) || dynamicSegmentPattern.test(rightSeg)) return false
    if (leftSeg !== rightSeg) return true
    if (leftSlash === -1 || rightSlash === -1) return false
    leftStart = leftSlash + 1
    rightStart = rightSlash + 1
  }
  return false
}

/**
 * Reads the route rules that Nitro serves and returns a function that finds a route rule that caches or prerenders a
 * guarded rou3 pattern. `toPattern` maps the path of a rule key to the rou3 pattern that the guard pattern is compared
 * with.
 *
 * The finder compares patterns, not sample paths. A rule that caches and matches at least one guarded path counts,
 * unless a `false` value of the same rule turns the cache off on all of these paths: the `false` rule must match every
 * guarded path, or every path of the caching rule, and h3 must merge it after the caching rule. A cache that more than
 * one `false` rule turns off together still counts. `toPattern` can fold the case of the rule paths, as Nuxt does when
 * its router is not case sensitive.
 */
export async function createCachingRouteRuleFinder(routeRules: RouteRules, toPattern: (path: string) => string = path => path): Promise<(guarded: string, query?: CachingRouteRuleQuery) => CachingRouteRule | undefined> {
  if (!Object.keys(routeRules).length) {
    const noop = () => undefined
    noDefaultCachingFinders.add(noop)
    return noop
  }
  const { normalizeRouteRules } = await import("h3/rules")
  const entries: RouteRuleEntry[] = Object.entries(normalizeRouteRules(routeRules)).map(([key, rules]) => {
    const [, method = "", path = key] = /^([A-Z]+) (\/.*)$/.exec(key) ?? []
    return { key, method, pattern: toPattern(path), rules }
  })
  const enabledRuleNames = new Set<string>()
  for (const entry of entries) {
    for (const [name, value] of Object.entries(entry.rules)) {
      if (value !== undefined && value !== false) enabledRuleNames.add(name)
    }
  }
  if (!enabledRuleNames.size) {
    const noop = () => undefined
    noDefaultCachingFinders.add(noop)
    return noop
  }

  const hasDefaultCaching = cachingRuleNames.some(name => enabledRuleNames.has(name))
  const { compareRoutes, routesOverlap } = await import("rou3")
  const compareCache = new Map<string, ReturnType<typeof compareRoutes>>()
  const overlapCache = new Map<string, boolean>()

  const memoCompare = (left: string, right: string) => {
    if (left === right) return "equal"
    if (staticPrefixDisjoint(left, right)) return "disjoint"
    const key = `${left}\0${right}`
    let relation = compareCache.get(key)
    if (relation === undefined) {
      relation = compareRoutes(left, right)
      compareCache.set(key, relation)
    }
    return relation
  }

  const memoOverlap = (left: string, right: string) => {
    if (left === right) return true
    if (staticPrefixDisjoint(left, right)) return false
    const key = left <= right ? `${left}\0${right}` : `${right}\0${left}`
    let overlaps = overlapCache.get(key)
    if (overlaps === undefined) {
      overlaps = routesOverlap(left, right)
      overlapCache.set(key, overlaps)
    }
    return overlaps
  }

  const covers = (pattern: string, target: string) => {
    const relation = memoCompare(pattern, target)
    return relation === "equal" || relation === "superset"
  }

  const appliedByMethod = new Map<string, RouteRuleEntry[]>()
  const cachingByMethodAndName = new Map<string, Map<string, CandidateBucket>>()
  const offByMethodAndName = new Map<string, Map<string, readonly RouteRuleEntry[]>>()

  const getApplied = (method: string): RouteRuleEntry[] => {
    let applied = appliedByMethod.get(method)
    if (!applied) {
      applied = entries.filter(entry => appliesTo(entry, method))
      appliedByMethod.set(method, applied)
    }
    return applied
  }

  const getOffEntries = (method: string, name: string, applied: readonly RouteRuleEntry[]): readonly RouteRuleEntry[] => {
    let byName = offByMethodAndName.get(method)
    if (!byName) offByMethodAndName.set(method, byName = new Map())
    let offs = byName.get(name)
    if (!offs) {
      offs = applied.filter(entry => entry.rules[name] === false)
      byName.set(name, offs)
    }
    return offs
  }

  const getBucket = (method: string, name: string, applied: readonly RouteRuleEntry[]): CandidateBucket => {
    let byName = cachingByMethodAndName.get(method)
    if (!byName) cachingByMethodAndName.set(method, byName = new Map())
    let bucket = byName.get(name)
    if (!bucket) {
      const offs = getOffEntries(method, name, applied)
      const all: CachingRuleCandidate[] = []
      const byFirstSegment = new Map<string, CachingRuleCandidate[]>()
      const wildcards: CachingRuleCandidate[] = []
      for (const entry of applied) {
        const value = entry.rules[name]
        if (value === undefined || value === false) continue
        let turnedOffForAll = false
        let subsetOffs: RouteRuleEntry[] | undefined
        for (const off of offs) {
          const relation = memoCompare(off.pattern, entry.pattern)
          if (relation === "equal") {
            if (methodOrder.indexOf(off.method) > methodOrder.indexOf(entry.method)) {
              turnedOffForAll = true
              break
            }
          }
          else if (relation === "subset") {
            ;(subsetOffs ??= []).push(off)
          }
        }
        if (turnedOffForAll) continue
        const candidate: CachingRuleCandidate = { entry, order: all.length, subsetOffs: subsetOffs ?? [] }
        all.push(candidate)
        const segment = staticFirstSegment(entry.pattern)
        if (segment) {
          let list = byFirstSegment.get(segment)
          if (!list) byFirstSegment.set(segment, list = [])
          list.push(candidate)
        }
        else {
          wildcards.push(candidate)
        }
      }
      bucket = { all, byFirstSegment, wildcards }
      byName.set(name, bucket)
    }
    return bucket
  }

  const matchesCandidate = (
    guarded: string,
    candidate: CachingRuleCandidate,
    applied: readonly RouteRuleEntry[],
    name: string,
    exempt: CachingRouteRuleQuery["exempt"],
  ): boolean => {
    if (!memoOverlap(guarded, candidate.entry.pattern)) return false
    if (candidate.subsetOffs.some(off => covers(off.pattern, guarded)) || exempt?.(candidate.entry, applied, name)) return false
    return true
  }

  const finder = (guarded: string, { methods = cachedMethods, names = cachingRuleNames, exempt }: CachingRouteRuleQuery = {}): CachingRouteRule | undefined => {
    const guardedSegment = staticFirstSegment(guarded)
    for (const method of methods) {
      const applied = getApplied(method)
      for (const name of names) {
        if (!enabledRuleNames.has(name)) continue
        const bucket = getBucket(method, name, applied)
        if (!bucket.all.length) continue
        if (!guardedSegment) {
          for (const candidate of bucket.all) {
            if (matchesCandidate(guarded, candidate, applied, name, exempt)) return { key: candidate.entry.key, name, method }
          }
          continue
        }
        const specific = bucket.byFirstSegment.get(guardedSegment)
        const wildcards = bucket.wildcards
        if (!wildcards.length) {
          if (!specific) continue
          for (const candidate of specific) {
            if (matchesCandidate(guarded, candidate, applied, name, exempt)) return { key: candidate.entry.key, name, method }
          }
          continue
        }
        if (!specific) {
          for (const candidate of wildcards) {
            if (matchesCandidate(guarded, candidate, applied, name, exempt)) return { key: candidate.entry.key, name, method }
          }
          continue
        }
        let i = 0
        let j = 0
        while (i < specific.length && j < wildcards.length) {
          const candidate = specific[i]!.order < wildcards[j]!.order ? specific[i++]! : wildcards[j++]!
          if (matchesCandidate(guarded, candidate, applied, name, exempt)) return { key: candidate.entry.key, name, method }
        }
        while (i < specific.length) {
          const candidate = specific[i++]!
          if (matchesCandidate(guarded, candidate, applied, name, exempt)) return { key: candidate.entry.key, name, method }
        }
        while (j < wildcards.length) {
          const candidate = wildcards[j++]!
          if (matchesCandidate(guarded, candidate, applied, name, exempt)) return { key: candidate.entry.key, name, method }
        }
      }
    }
    return undefined
  }

  if (!hasDefaultCaching) {
    const fastFinder = (guarded: string, query?: CachingRouteRuleQuery): CachingRouteRule | undefined => {
      const names = query?.names
      if (!names || names.every(name => !enabledRuleNames.has(name))) return undefined
      return finder(guarded, query)
    }
    noDefaultCachingFinders.add(fastFinder)
    return fastFinder
  }

  for (const method of cachedMethods) {
    const applied = getApplied(method)
    for (const name of cachingRuleNames) {
      if (enabledRuleNames.has(name)) getBucket(method, name, applied)
    }
  }
  return finder
}
