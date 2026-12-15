/** A Skill Source owns its revision choice. Each reader fixes that choice once, even across a concurrent update. */
import { defineErrors } from "@vite-hub/runtime"
import type { SkillSourceOptions } from "../skills.ts"

const revisionErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    SKILL_REVISION_INVALID: {
      why: ({ name, agent }: { name: string, agent: string }) => `The stored revision for Skill ${JSON.stringify(name)} on Agent ${JSON.stringify(agent)} is invalid.`,
      fix: "Restore the current and previous revision strings in the store, or remove the entry to use the configured revision.",
    },
  },
})

export const skillRevisions: unique symbol = Symbol.for("vitehub.skill.revisions")

export function revisionControl(name: string, initial: string, options: NonNullable<SkillSourceOptions["revisions"]>, validate: (revision: string) => Promise<unknown>) {
  const { agent, store } = options
  const key = `vitehub:skills:revision:${encodeURIComponent(agent)}:${encodeURIComponent(name)}`
  let pending = Promise.resolve()

  async function read() {
    const [error, value] = await store.get(key)
    if (error) throw error
    if (value == null) return { revision: initial }
    if (!Array.isArray(value) || typeof value[0] !== "string" || typeof value[1] !== "string") throw revisionErrors.SKILL_REVISION_INVALID({ name, agent })
    return { revision: value[0], previous: value[1] }
  }

  async function list() {
    return [...new Set(await options.list())]
  }

  async function change(expected: string, revision: string) {
    if (!(await list()).includes(revision)) return "unavailable"
    if ((await read()).revision !== expected) return "stale"
    if (revision !== expected) {
      await validate(revision)
      const [error] = await store.set(key, [revision, expected])
      if (error) throw error
    }
    return "saved"
  }

  return {
    agent, read, list,
    select(expected: string, revision: string) {
      const result = pending.then(() => change(expected, revision))
      pending = result.then(() => {}, () => {})
      return result
    },
  }
}

export function hasSkillRevisions(source: object): source is { [skillRevisions]: ReturnType<typeof revisionControl> } {
  return skillRevisions in source
}
