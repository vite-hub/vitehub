/**
 * The symbol keys that a base Agent Definition stores its resolved parts under, such as its model, Driver and data schema.
 * The keys use `Symbol.for()`, so a copy of the package in another bundle reads the same keys.
 * This module holds keys only. It does not read or write a Definition.
 */
export const syntheticWorkspaceRun: unique symbol = Symbol.for("vitehub.syntheticWorkspaceRun")
// The Agent Dev Loop sets this on an Agent that runs one Capability CLI command directly.
export const capabilityCliRunSurface: unique symbol = Symbol.for("vitehub.capabilityCliRunSurface")
export const baseAgentResolve: unique symbol = Symbol.for("vitehub.baseAgentResolve")
export const baseAgentModel: unique symbol = Symbol.for("vitehub.baseAgentModel")
export const baseAgentDriverKind: unique symbol = Symbol.for("vitehub.baseAgentDriverKind")
export const baseAgentDriver: unique symbol = Symbol.for("vitehub.baseAgentDriver")
export const baseAgentDefinitionResolve: unique symbol = Symbol.for("vitehub.baseAgentDefinitionResolve")
export const baseAgentDefinitionHealth: unique symbol = Symbol.for("vitehub.baseAgentDefinitionHealth")
export const baseAgentDefinitionStatus: unique symbol = Symbol.for("vitehub.baseAgentDefinitionStatus")
export const baseAgentOutput: unique symbol = Symbol.for("vitehub.baseAgentOutput")
export const baseAgentData: unique symbol = Symbol.for("vitehub.baseAgentData")
export const baseAgentIntercept: unique symbol = Symbol.for("vitehub.baseAgentIntercept")
