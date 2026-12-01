const transactionActive = Symbol.for("vitehub.database.postgres.transaction-active")

export function trackPostgresTransactionScopes(database: object, parentActive: () => boolean = () => true): void {
  const transaction: unknown = Reflect.get(database, "transaction")
  if (typeof transaction !== "function") return
  Object.defineProperty(database, "transaction", {
    configurable: true,
    writable: true,
    value(this: object, callback: (tx: object) => unknown, ...options: unknown[]) {
      return Reflect.apply(transaction, this, [async (tx: object) => {
        let open = true
        const active = () => open && parentActive()
        Object.defineProperty(tx, transactionActive, { value: active })
        trackPostgresTransactionScopes(tx, active)
        try {
          return await callback(tx)
        }
        finally {
          open = false
        }
      }, ...options])
    },
  })
}
