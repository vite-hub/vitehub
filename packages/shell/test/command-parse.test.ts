import { describe, expect, it } from "vitest"

import { parseShellCommand, splitShellCommandSegments } from "../src/command/parse.ts"
import { createReadonlyWorkspaceFs, runWorkspaceInspectionCommand } from "../src/workspace/index.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"

describe("shell command parsing", () => {
  it.each([
    ["keeps backslashes literal inside single quotes", "printf '%s\\n' 'hello'", ["printf", "%s\\n", "hello"]],
    ["retains empty quoted arguments", "cmd '' \"\" end", ["cmd", "", "", "end"]],
    ["escapes only shell escape characters inside double quotes", String.raw`cmd "%s\n" "a\qb" "\$\`\"\\"`, ["cmd", "%s\\n", "a\\qb", "$`\"\\"]],
    ["joins adjacent quoted and unquoted fragments", "cmd pre''\"middle\"'end'", ["cmd", "premiddleend"]],
    ["keeps compound statements visible as a command word", "if true; then rm README.md; fi", ["if"]],
    ["does not treat a leading comment as a trailing comment", "# note\nrm README.md", ["rm", "README.md"]],
    ["uses the parsed shell AST for assignments and substitutions", "FOO=bar echo $(pwd) 'x'", ["FOO=bar", "echo", "$(pwd)", "x"]],
    ["removes escaped newlines outside single quotes", "cmd \\\nword \"a\\\nb\" 'a\\\nb'", ["cmd", "word", "ab", "a\\\nb"]],
  ])("%s", async (_label, command, expected) => {
    await expect(parseShellCommand(command)).resolves.toEqual(expected)
  })
})

describe("command segment splitting", () => {
  it.each([
    { command: 'cat "docs/re\\\nadme.md"', joined: 'cat "docs/readme.md"' },
    { command: "cat \\\n'docs/readme.md'", joined: "cat 'docs/readme.md'" },
  ])("removes the full line continuation in $command", async ({ command, joined }) => {
    await expect(splitShellCommandSegments(command)).resolves.toMatchObject([{ command: joined, followsPipe: false }])
    const workspace = new MemoryWorkspace({ "docs/readme.md": "mounted content\n" })
    const result = await runWorkspaceInspectionCommand(workspace, command, {
      commands: ["cat"],
      fs: createReadonlyWorkspaceFs(workspace),
    })
    expect(result).toMatchObject({ event: "command_finished", exitCode: 0, stdout: "mounted content\n" })
    expect(result.workspaceGuardrail).toBeUndefined()
  })

  it("ends a comment at the newline even when it ends in a backslash", async () => {
    await expect(splitShellCommandSegments("echo a # note \\\nrm -rf x")).resolves.toMatchObject([
      { command: "echo a # note \\", separatorAfter: "\n", words: ["echo", "a"] },
      { command: "rm -rf x", words: ["rm", "-rf", "x"] },
    ])
  })

  it.each([";", "&&", "||", "|", "\n"] as const)("finds %j after single-quoted backslash and ANSI-C escaped quote", async (separator) => {
    await expect(splitShellCommandSegments(`printf '%s' '\\' ${separator} cat docs/readme.md`)).resolves.toMatchObject([
      { command: "printf '%s' '\\' ", followsPipe: false, separatorAfter: separator },
      { command: " cat docs/readme.md", followsPipe: separator === "|" },
    ])
    const ansi = String.raw`printf '%s' $'it\'s'`
    await expect(splitShellCommandSegments(`${ansi} ${separator} rg needle .`)).resolves.toMatchObject([
      { command: `${ansi} `, followsPipe: false, separatorAfter: separator },
      { command: " rg needle .", followsPipe: separator === "|" },
    ])
  })

  it.each(["printf '%s' 'a\\\nb'", "printf '%s' $'a\\\nb'"])("preserves backslash-newline inside %s", async (command) => {
    await expect(splitShellCommandSegments(command)).resolves.toMatchObject([{ command, followsPipe: false }])
  })

  it("handles UTF-16 AST offsets, |&, escaped dollars, and heredoc statement words", async () => {
    await expect(splitShellCommandSegments("echo 😀; rg needle .")).resolves.toMatchObject([
      { command: "echo 😀", followsPipe: false, separatorAfter: ";" },
      { command: " rg needle .", followsPipe: false },
    ])
    await expect(splitShellCommandSegments("echo ok |& rg needle .")).resolves.toMatchObject([
      { command: "echo ok ", followsPipe: false, separatorAfter: "|" },
      { command: " rg needle .", followsPipe: true },
    ])
    const escaped = String.raw`printf '%s' \$'\'`
    await expect(splitShellCommandSegments(`${escaped}; rg needle .`)).resolves.toMatchObject([
      { command: escaped, followsPipe: false, separatorAfter: ";" },
      { command: " rg needle .", followsPipe: false },
    ])
    await expect(splitShellCommandSegments("cat <<EOF | rg needle\nhi\nEOF")).resolves.toEqual([
      { command: "cat <<EOF ", followsPipe: false, separatorAfter: "|", words: ["cat", "<<EOF"] },
      { command: " rg needle", followsPipe: true, words: ["rg", "needle"] },
    ])
  })

  it.each([
    "printf '%s' '\\'; rg needle .",
    "echo ok |& rg needle .",
    String.raw`printf '%s' $'it\'s'; rg needle .`,
  ])("applies the broad-search guardrail after %s", async (command) => {
    const workspace = new MemoryWorkspace({ "docs/readme.md": "needle\n" })
    const result = await runWorkspaceInspectionCommand(workspace, command, {
      commands: ["echo", "printf", "rg"],
      fs: createReadonlyWorkspaceFs(workspace),
    })
    expect(result).toMatchObject({
      event: "policy_denied",
      exitCode: 126,
      workspaceGuardrail: { kind: "broad_search" },
    })
  })
})
