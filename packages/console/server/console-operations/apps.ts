import { checkProject, linkProject, projectNotFound, unlinkProject } from "../utils/console.ts"
import { answerOf, problemOf } from "./context.ts"

import type { ConsoleApp, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ConsoleOperationGroup } from "./context.ts"

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/u.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`
}

export const appsHandlers: ConsoleOperationGroup<"apps"> = {
  "apps.list": async (_input, { member }) => {
    const { projects, team } = await member()
    return { apps: await projects.list(), team }
  },
  "apps.link": async (input, { member, origin, surface }) => {
    const response = await linkProject(await member(), input)
    // SAFETY: A `200` or `201` of `linkProject()` has the project.
    const { project } = await answerOf(response) as { project: ConsoleApp }
    const created = response.status === 201
    if (project.keyVariable === null) {
      return {
        app: project,
        created,
        script: `<script type="module" src="${origin}/hosted-comments.js" data-vitehub-comments="${project.id}"></script>`,
        next: `Add the script to the HTML of ${project.url} and of the pages to review, then open ${project.url}?vitehub and choose Comments.`,
      }
    }
    const next = surface === "mcp"
      ? `Set ${project.keyVariable} in the environment of ${project.url}, with console: true in its vitehub config. Deploy it, then call check_app with id ${project.id}. A supported production \`vitehub deploy\` without --no-console can set the key for you. Use \`vitehub whoami\` to check that the CLI is signed in as an owner or admin of the same team in this Console, then verify that deploy reports this app link as linked.`
      : `Set ${project.keyVariable} in the environment of ${project.url} and enable console: true in its vitehub config. On Node, also set publicUrl: ${JSON.stringify(new URL(project.url).origin)} in that config. Deploy it, then run \`vitehub apps check ${shellQuote(project.id)} --console ${shellQuote(origin)}\`.`
    return { app: project, created, variable: `${project.keyVariable}=${project.publicKey}`, next }
  },
  "apps.check": async ({ id }, { member, surface }) => {
    const response = await checkProject(await member(), id, surface === "mcp" ? { surface } : {})
    // SAFETY: `checkProject()` answers `{ answer, linked, status }`.
    return await answerOf(response) as ConsoleOperationOutput<"apps.check">
  },
  "apps.unlink": async ({ deleteHostedComments, id }, { member }) => {
    const caller = await member()
    const project = await caller.projects.get(id)
    if (!project) throw await problemOf(projectNotFound())
    await answerOf(await unlinkProject(caller, id, deleteHostedComments === true))
    return { unlinked: id, app: project, next: project.keyVariable ? `Remove ${project.keyVariable} from the environment of ${project.url}.` : "" }
  },
}
