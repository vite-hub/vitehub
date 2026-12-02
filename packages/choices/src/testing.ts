import { choicesDiagnostics } from "./diagnostics.ts"
import { resolveSelection } from "./selection-gateway.ts"

import type { AiGatewayAsk } from "@vite-hub/gateways"
import type { SelectionGateway } from "./selection-gateway.ts"
import type { ChoiceGroups, ChoiceValue, GroupsContext, GroupValue, MultipleSelection, SingleSelection } from "./types.ts"

type MaybePromise<T> = T | Promise<T>

/** Return it from `selectionGateway()` to say that the options cannot express the text. `resolve()` returns `DECISIONS_R0004`. */
export const unsupported: unique symbol = Symbol("unsupported")

type GroupSelection<TValue> = TValue | null | undefined | { exclude?: readonly TValue[], include?: readonly TValue[] }

/**
 * The selection that `selectionGateway()` answers, keyed by group: an option value or `null` for a group with `multiple: false`,
 * and `{ include, exclude }` for the other groups. A group that you leave out selects nothing.
 * Pass `typeof groups` as the type argument of `selectionGateway()` to check the keys and values.
 */
export type TestSelection<TGroups extends ChoiceGroups = ChoiceGroups> = string extends keyof TGroups
  ? { readonly [group: string]: GroupSelection<ChoiceValue> }
  : { readonly [K in keyof TGroups]?: TGroups[K] extends { multiple: false }
      ? GroupValue<TGroups[K]> | null
      : { exclude?: readonly GroupValue<TGroups[K]>[], include?: readonly GroupValue<TGroups[K]>[] } }

type TestContext<TGroups extends ChoiceGroups> = string extends keyof TGroups ? unknown : GroupsContext<TGroups>

type TestAnswer<TGroups extends ChoiceGroups> = TestSelection<TGroups> | typeof unsupported

function invalid(problem: string): Error {
  return choicesDiagnostics.DECISIONS_TESTING_SELECTION_INVALID({ problem })
}

/**
 * A gateway for unit tests: `resolve()` returns the selection that you give, keyed by your own groups and option values.
 * Pass a function to answer from the text and the `context` of the request. Return `unsupported` for `DECISIONS_R0004`,
 * and throw for `DECISIONS_R0005`. The values are checked against the loaded options without applying model thresholds.
 *
 * @example
 * defineChoices({ gateway: selectionGateway({ supplier: { include: ['nord'] }, chart: 'line' }), groups })
 */
export function selectionGateway<TGroups extends ChoiceGroups = ChoiceGroups>(
  selection: TestAnswer<TGroups> | ((text: string, context: TestContext<TGroups>) => MaybePromise<TestAnswer<TGroups>>),
): { ask: AiGatewayAsk } {
  const gateway: SelectionGateway = {
    async ask() {
      throw invalid("selectionGateway() only works as the gateway of defineChoices().")
    },
    async [resolveSelection](plan, keys, context) {
      const selected = typeof selection === "function" ? await selection(plan.query, context as TestContext<TGroups>) : selection
      if (selected === unsupported) return undefined
      const values: Readonly<Record<string, GroupSelection<ChoiceValue>>> = selected
      const unknown = Object.keys(values).filter(key => !keys.includes(key))
      if (unknown.length) throw invalid(`The selection names ${unknown.map(key => JSON.stringify(key)).join(", ")}, but the groups are ${keys.map(key => JSON.stringify(key)).join(", ")}.`)

      return Object.fromEntries(plan.groups.map((group, index): [string, MultipleSelection | SingleSelection] => {
        const key = keys[index]!
        const value = Object.hasOwn(values, key) ? values[key] : undefined
        const optionValues = group.options.map(option => option.value)
        const checkValue = (item: ChoiceValue) => {
          if (!optionValues.includes(item)) throw invalid(`Group "${key}" has no option with the value ${JSON.stringify(item)}.`)
        }
        if (!group.multiple) {
          if (typeof value === "object" && value !== null) throw invalid(`Group "${key}" has multiple: false. Select one option value or null, not { include, exclude }.`)
          const chosen = value ?? null
          if (chosen !== null) checkValue(chosen)
          const ranked = optionValues.map(item => ({ probability: item === chosen ? 1 : 0, value: item })).sort((left, right) => right.probability - left.probability)
          return [key, { confidence: chosen === null ? 0 : 1, ranked, value: chosen }]
        }
        if (value !== undefined && (typeof value !== "object" || value === null || Array.isArray(value))) throw invalid(`Group "${key}" takes any number of options. Select { include, exclude }, not one value.`)
        const include = value?.include ?? []
        const exclude = value?.exclude ?? []
        if (!Array.isArray(include) || !Array.isArray(exclude)) throw invalid(`Group "${key}" needs arrays of option values for include and exclude.`)
        for (const item of [...include, ...exclude]) checkValue(item)
        const both = include.find(item => exclude.includes(item))
        if (both !== undefined) throw invalid(`Group "${key}" includes and excludes ${JSON.stringify(both)}. Put each option value in one list.`)
        return [key, { exclude: optionValues.filter(item => exclude.includes(item)), include: optionValues.filter(item => include.includes(item)) }]
      }))
    },
  }
  return gateway
}

export { wordGateway } from "./word-gateway.ts"
