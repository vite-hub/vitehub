export function regExpFlags(value: RegExp): string {
  const flags = [
    ["hasIndices", "d"],
    ["global", "g"],
    ["ignoreCase", "i"],
    ["multiline", "m"],
    ["dotAll", "s"],
    ["unicode", "u"],
    ["unicodeSets", "v"],
    ["sticky", "y"],
  ] as const
  return flags.filter(([property]) => {
    try {
      return Object.getOwnPropertyDescriptor(RegExp.prototype, property)?.get?.call(value) === true
    }
    catch {
      return false
    }
  }).map(([, flag]) => flag).join("")
}

export function regExpLastIndex(value: RegExp): unknown {
  return Object.getOwnPropertyDescriptor(value, "lastIndex")?.value
}
