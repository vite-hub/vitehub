import type { PackageServerEnvField, PackageServerEnvFields } from "@vite-hub/internal/build/vite"

import type { ResolvedWorkflowOptions, WorkflowRuntimeConfigValue } from "./types.ts"

const descriptions = {
  postgresUrl: "The Postgres URL of the database that stores the OpenWorkflow runs.",
  sqlitePath: "The path of the SQLite file that stores the OpenWorkflow runs.",
  namespaceId: "The namespace that keeps the runs of this app apart from other apps in the same database.",
  schema: "The Postgres schema of the OpenWorkflow tables.",
} as const

function valueField(value: WorkflowRuntimeConfigValue | undefined, secret: boolean, description: string): PackageServerEnvField | undefined {
  if (value === undefined || typeof value === "string") return
  const names = value.source?.names ?? (value.source?.name ? [value.source.name] : [])
  return names.length ? { names, secret, description } : undefined
}

/**
 * The Server Env fields that OpenWorkflow reads, so Setup pages show them. The same variables as
 * `workflowDeploymentEnv()`. Cloudflare Workflows and Vercel Workflow read none.
 */
export function workflowServerEnv(workflow: ResolvedWorkflowOptions | false | undefined): PackageServerEnvFields {
  if (!workflow || workflow.driver !== "openworkflow") return {}
  const { postgres, sqlite } = workflow
  const namespaceId = { names: ["OPENWORKFLOW_NAMESPACE_ID"], secret: false, description: descriptions.namespaceId }
  const schema = postgres?.schema ? undefined : { names: ["OPENWORKFLOW_SCHEMA"], secret: false, description: descriptions.schema }
  const fields: Record<string, PackageServerEnvField | undefined> = postgres?.url !== undefined
    ? { postgresUrl: valueField(postgres.url, true, descriptions.postgresUrl), namespaceId: postgres.namespaceId ? undefined : namespaceId, schema }
    : sqlite?.path !== undefined
      ? { sqlitePath: valueField(sqlite.path, false, descriptions.sqlitePath), namespaceId: sqlite.namespaceId ? undefined : namespaceId }
      : {
          sqlitePath: { names: ["OPENWORKFLOW_SQLITE_PATH"], secret: false, description: descriptions.sqlitePath },
          postgresUrl: { names: ["OPENWORKFLOW_POSTGRES_URL", "DATABASE_URL"], secret: true, description: descriptions.postgresUrl },
          namespaceId: postgres?.namespaceId && sqlite?.namespaceId ? undefined : namespaceId,
          schema,
        }
  return Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, PackageServerEnvField] => entry[1] !== undefined))
}
