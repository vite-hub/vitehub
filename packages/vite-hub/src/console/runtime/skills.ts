import * as v from "valibot"

export interface ConsoleSkillPin {
  name: string
  revision: string
  path: string
  choices?: string[]
  previous?: string
  unavailable?: boolean
}

const skillPin: v.GenericSchema<unknown, ConsoleSkillPin> = v.object({
  name: v.string(),
  revision: v.string(),
  path: v.string(),
  choices: v.optional(v.array(v.string())),
  previous: v.optional(v.string()),
  unavailable: v.optional(v.boolean()),
})

export const consoleSkillsSchema: v.GenericSchema<unknown, {
  agents: string[]
  agent?: string
  pins?: ConsoleSkillPin[]
  files: { path: string, size: number }[]
}> = v.object({
  agents: v.array(v.string()),
  agent: v.optional(v.string()),
  pins: v.optional(v.array(skillPin)),
  files: v.array(v.object({ path: v.string(), size: v.number() })),
})
export const consoleSkillFileSchema: v.GenericSchema<unknown, { path: string, content: string, size: number }> = v.object({ path: v.string(), content: v.string(), size: v.number() })
export type ConsoleSkills = v.InferOutput<typeof consoleSkillsSchema>
export type ConsoleSkillFile = v.InferOutput<typeof consoleSkillFileSchema>
