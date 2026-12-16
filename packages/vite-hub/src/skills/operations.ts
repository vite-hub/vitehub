import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { ServedSkillSummary } from "./runtime.ts"

const runtime = () => import("./runtime.ts")

function defineServedSkillsOperation<const Name extends string, Input, Output>(definition: Omit<OperationInit<Input, Output>, "section" | "user"> & { name: Name }): OperationDefinition<Input, Output, Name> {
  return defineOperation({ ...definition, mcp: { catalog: true }, section: "served-skills", user: false })
}

function formatList(skills: ServedSkillSummary[]): string {
  if (!skills.length) return "No served skills.\n"
  return `${table([["NAME", "STATE", "FILES"], ...skills.map(skill => [skill.name, skill.enabled ? "on" : "off", String(skill.files)])])}\n`
}

const list = defineServedSkillsOperation({
  cli: { default: true, format: formatList },
  description: "List the Agent Skills that server/skills.ts serves to coding agents, and whether each one is on.",
  input: v.strictObject({}),
  kind: "read",
  name: "served-skills.list",
  run: async () => (await runtime()).listServedSkills(),
})

const set = defineServedSkillsOperation({
  cli: { positional: ["name", "enabled"], format: (skill: ServedSkillSummary) => `${skill.name} is ${skill.enabled ? "on" : "off"}.\n` },
  description: "Turn one served Agent Skill on or off for every server instance, without a deploy.",
  input: v.strictObject({ name: v.pipe(v.string(), v.minLength(1)), enabled: v.boolean() }),
  kind: "write",
  name: "served-skills.set",
  report: skill => `${skill.name} is ${skill.enabled ? "on" : "off"}.`,
  run: async ({ name, enabled }) => (await runtime()).setServedSkill(name, enabled),
})

/** The `served-skills.*` operations: list and set. The Console, `vitehub served-skills`, and agents run them. */
export const servedSkillsOperations: readonly AnyOperation[] = [list, set]

export type { ServedSkillSummary }
