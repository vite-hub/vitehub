/**
 * Define operations that the Console, the CLI, MCP, and Agents call. A Vite plugin contributes them with
 * `vitehub: { operations: [{ module, export }] }`. Read https://vitehub.dev/docs/console/operations.
 */
export { defineOperation } from "@vite-hub/internal/operation-definition"
export type { Failure, Result } from "@vite-hub/internal/operations"
export type {
  AppOperationDefinition,
  OperationAccess,
  OperationActor,
  OperationApp,
  OperationConsoleColumn,
  OperationConsoleDetail,
  OperationConsoleDetailElement,
  OperationConsoleSection,
  OperationConsoleSections,
  OperationContributingPlugin,
  OperationContributionEntry,
  OperationContributions,
  OperationDefinition,
  OperationKind,
  OperationRunContext,
  OperationUser,
} from "@vite-hub/internal/operation-definition"
