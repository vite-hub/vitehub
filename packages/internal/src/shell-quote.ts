/** Quote `value` as one word for a POSIX shell. Use it in a script that ViteHub runs or writes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** {@link shellQuote}, but a value that needs no quotes stays as it is. Use it in a command that a person reads or copies. */
export function shellArgument(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : shellQuote(value)
}
