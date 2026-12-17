/**
 * Definitions for the whocalls registries of operations that the Console runs itself: its account operations and the
 * Comments operations of a site. `run` replaces the handler of a definition, and `App` is what one call gives it as
 * `ctx.app`.
 *
 * Invariants: a definition keeps its name, schema, and exclusions. `run` gets input that the schema accepted. The
 * section check of the linked app is left out: the caller of the registry checks access and confirmation.
 */
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { Operation, RunContext } from "whocalls"

export function consoleHandledOperation<App>(operation: AnyOperation, run: (input: unknown, app: App) => Promise<unknown>): Operation<App> {
  const { allow: _allow, ...definition } = operation
  return { ...definition, run: (input: unknown, ctx: RunContext<App>) => run(input, ctx.app) }
}
