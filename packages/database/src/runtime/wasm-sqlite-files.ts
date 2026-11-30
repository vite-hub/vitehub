const fileBackedWasmClients = new WeakSet<object>()

export function markFileBackedWasmSqliteClient(client: object): void {
  fileBackedWasmClients.add(client)
}

export function isFileBackedWasmSqliteClient(client: object): boolean {
  return fileBackedWasmClients.has(client)
}
