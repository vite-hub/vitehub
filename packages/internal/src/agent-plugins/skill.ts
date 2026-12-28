/*
 * The Agent Skills rules that a Skill of a plugin must meet: a `SKILL.md` that starts with a YAML frontmatter block
 * whose `name` matches the folder and whose `description` is set. The caller parses the YAML with its own parser and
 * maps the problem to its own report or diagnostic.
 */
import { isPlainRecord } from "../object.ts"
import { optionalSkillFieldProblem } from "./shared.ts"

const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** The YAML text of the frontmatter block at the start of a `SKILL.md`, or `undefined` when it has none. */
export function skillFrontmatterBlock(markdown: string): string | undefined {
  return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown.replace(/^\uFEFF/, ""))?.[1]
}

/**
 * The `name` and `description` of the parsed frontmatter of a Skill, or the problem that makes it invalid. With
 * `folder`, the `name` must also be the name of the folder of the Skill.
 */
export function checkSkillFrontmatter(frontmatter: unknown, folder?: string): { name: string, description: string } | { problem: string } {
  if (!isPlainRecord(frontmatter)) return { problem: "The frontmatter is not a YAML mapping." }
  const { description, name } = frontmatter
  if (typeof name !== "string" || name.length > 64 || !namePattern.test(name)) {
    return { problem: `The frontmatter needs a \`name\` of lowercase letters, digits, and single hyphens, at most 64 characters.${typeof name === "string" ? ` It is ${JSON.stringify(name)}.` : ""}` }
  }
  if (folder !== undefined && name !== folder) return { problem: `The frontmatter \`name\` is ${JSON.stringify(name)}, but the folder is ${JSON.stringify(folder)}.` }
  if (typeof description !== "string" || !description.trim() || description.length > 1024) return { problem: "The frontmatter needs a `description` of 1 to 1024 characters." }
  const problem = optionalSkillFieldProblem(frontmatter)
  if (problem) return { problem }
  return { description, name }
}
