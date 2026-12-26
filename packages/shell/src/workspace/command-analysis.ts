import { splitShellCommandSegments } from "../command/parse.ts"

export interface WorkspaceInspectionCommandSegment {
  command: string
  followsPipe: boolean
  invalid?: boolean
  paths: string[]
  searchRecursive: boolean
  separatorAfter?: "&&" | "||" | "|" | ";" | "\n"
  words: string[]
}

export async function analyzeWorkspaceInspectionCommand(command: string): Promise<WorkspaceInspectionCommandSegment[]> {
  return (await splitShellCommandSegments(command)).map(segment => ({
    ...segment,
    paths: shellPathArguments(segment.words),
    searchRecursive: hasRecursiveGrepFlag(segment.words),
  }))
}

function shellPathArguments(words: string[]) {
  switch (words[0]) {
    case "rg":
    case "grep":
      return commandPathArguments(words[0], words)
    case "find":
      return findPathArguments(words)
    case "cat":
    case "head":
    case "tail":
    case "wc":
    case "ls":
      return fileCommandPathArguments(words)
    default:
      return []
  }
}

function findPathArguments(words: string[]) {
  const paths: string[] = []
  let collectingPaths = true
  const args = words.slice(1)
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (isShellOperator(arg)) break
    if (arg === "--") {
      paths.push(...pathArgumentsUntilShellBoundary(args.slice(index + 1)))
      break
    }
    if (collectingPaths && isFindLeadingOption(arg)) continue
    if (arg.startsWith("-")) break
    collectingPaths = false
    paths.push(arg)
  }
  return paths
}

function fileCommandPathArguments(words: string[]) {
  const paths: string[] = []
  for (let index = 1; index < words.length; index++) {
    const arg = words[index]!
    if (arg === "--") {
      paths.push(...pathArgumentsUntilShellBoundary(words.slice(index + 1)))
      break
    }
    if (isShellOperator(arg)) break
    if (arg.startsWith("-")) {
      if (takesFileCommandOptionValue(words[0]!, arg)) index += 1
      continue
    }
    paths.push(arg)
  }
  return paths
}

function isShellOperator(arg: string) {
  return arg === "&&" || arg === "||" || isRedirectOperator(arg)
}

function isRedirectOperator(arg: string) {
  return /^\d*[<>]/.test(arg)
}

function isSeparateRedirectOperator(arg: string) {
  return /^(?:\d*)[<>]+&?\d*$/.test(arg)
}

function isFindLeadingOption(arg: string) {
  return arg === "-H" || arg === "-L" || arg === "-P"
}

function commandPathArguments(command: string, words: string[]) {
  const args = words.slice(1)
  const paths: string[] = []
  let sawPattern = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "--") {
      paths.push(...searchPathArgumentsAfterTerminator(args.slice(index + 1), sawPattern))
      break
    }
    if (isRedirectOperator(arg)) {
      if (sawPattern) break
      if (isSeparateRedirectOperator(arg)) index += 1
      continue
    }
    if (isShellOperator(arg) && sawPattern) break
    if (arg.startsWith("-")) {
      if (takesOptionValue(command, arg)) {
        if (takesSearchPatternOptionValue(arg)) sawPattern = true
        index += 1
      }
      else if (takesInlineOptionValue(command, arg)) {
        continue
      }
      else if (takesInlineSearchPatternOptionValue(arg)) {
        sawPattern = true
      }
      continue
    }
    if (!sawPattern) {
      sawPattern = true
      continue
    }
    paths.push(arg)
  }
  return paths
}

function searchPathArgumentsAfterTerminator(args: string[], sawPattern: boolean) {
  if (sawPattern) return pathArgumentsUntilShellBoundary(args)
  return pathArgumentsUntilShellBoundary(args.slice(1))
}

const grepValueOptions = new Set([
  "-A", "-B", "-C", "-e", "-f", "-m", "-d",
  "--after-context", "--before-context", "--context", "--directories",
  "--exclude", "--exclude-dir", "--exclude-from", "--file", "--include", "--max-count", "--regexp",
])

const rgExtraValueOptions = new Set([
  "-g", "-t", "-T", "--glob", "--iglob", "--ignore-file",
  "--max-depth", "--max-filesize", "--pre", "--type", "--type-add", "--type-clear", "--type-not",
])

const grepInlineValueOptions = new Set(["--directories", "--exclude", "--exclude-dir", "--exclude-from", "--include"])
const rgExtraInlineValueOptions = new Set(["--iglob", "--ignore-file", "--max-depth", "--max-filesize", "--pre", "--type", "--type-add", "--type-clear", "--type-not"])

function takesOptionValue(command: string, arg: string) {
  return grepValueOptions.has(arg) || (command !== "grep" && rgExtraValueOptions.has(arg))
}

function takesInlineOptionValue(command: string, arg: string) {
  if (arg.startsWith("-d") && arg !== "-d") return true
  const eq = arg.indexOf("=")
  if (eq < 0) return false
  const flag = arg.slice(0, eq)
  return grepInlineValueOptions.has(flag) || (command !== "grep" && rgExtraInlineValueOptions.has(flag))
}

function takesSearchPatternOptionValue(arg: string) {
  return arg === "-e" || arg === "-f" || arg === "--regexp" || arg === "--file"
}

function takesInlineSearchPatternOptionValue(arg: string) {
  return arg.startsWith("--regexp=")
    || arg.startsWith("--file=")
    || (arg.startsWith("-e") && arg !== "-e")
    || (arg.startsWith("-f") && arg !== "-f")
}

function takesFileCommandOptionValue(command: string, arg: string) {
  if (command === "head" || command === "tail") {
    return arg === "-c"
      || arg === "-n"
      || arg === "--bytes"
      || arg === "--lines"
  }
  if (command === "ls") {
    return arg === "-I" || arg === "--ignore"
  }
  return false
}

function pathArgumentsUntilShellBoundary(args: string[]) {
  const paths: string[] = []
  for (const arg of args) {
    if (isShellOperator(arg)) break
    paths.push(arg)
  }
  return paths
}

function hasRecursiveGrepFlag(words: string[]) {
  const args = words.slice(1)
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "--recursive" || arg === "-r" || arg === "-R") return true
    if (arg === "--directories" || arg === "-d") return args[index + 1] === "recurse"
    if (arg === "--directories=recurse" || arg === "-drecurse") return true
    if (arg.startsWith("-d") && arg !== "-d") continue
    if (takesOptionValue("grep", arg)) {
      index += 1
      continue
    }
    if (takesInlineSearchPatternOptionValue(arg)) continue
    if (!/^-[^-]/.test(arg)) return false
    if ((arg.startsWith("-e") || arg.startsWith("-f")) && arg.length > 2) return false
    if (arg.includes("r") || arg.includes("R")) return true
  }
  return false
}
