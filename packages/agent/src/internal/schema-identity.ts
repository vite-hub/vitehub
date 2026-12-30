export const schemaDatabaseKey: unique symbol = Symbol.for("vitehub.database.schema-database")

export function readSchemaIdentity(value: unknown): object | undefined {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return undefined
  const identity: unknown = Reflect.get(value, schemaDatabaseKey)
  return (typeof identity === "object" && identity !== null) || typeof identity === "function" ? identity : undefined
}

export function schemaIdentity<Target extends object>(value: Target): object {
  return readSchemaIdentity(value) ?? value
}

export function stampSchemaIdentity<Target extends object>(target: Target, identity: unknown): Target {
  if (identity !== null && (typeof identity === "object" || typeof identity === "function") && identity !== target && Object.isExtensible(target)) {
    Object.defineProperty(target, schemaDatabaseKey, { configurable: true, value: identity })
  }
  return target
}
