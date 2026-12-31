import { describe, expect, it, vi } from "vitest"

import { createJustBashDriver } from "../src/providers/just-bash.ts"
import {
  createReadonlyWorkspaceFs,
  createWritableWorkspaceFs,
  runWorkspaceInspectionCommand,
  workspaceMountPoint,
} from "../src/workspace/index.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"

const searchTooBroad = {
  event: "policy_denied",
  exitCode: 126,
  stdout: expect.stringContaining("Workspace search is too broad"),
}

const noMountOrSearchError = {
  stderr: expect.not.stringContaining("Workspace path is not mounted"),
  stdout: expect.not.stringContaining("Workspace search is too broad"),
}

const noMountError = {
  stderr: expect.not.stringContaining("Workspace path is not mounted"),
  stdout: expect.not.stringContaining("Workspace path is not mounted"),
}

const substitutionDenied = {
  event: "policy_denied",
  exitCode: 126,
  stderr: expect.stringContaining("Unsupported workspace shell command: shell substitution"),
}

type InspectionOptions = Parameters<typeof runWorkspaceInspectionCommand>[2]

function inspector(workspace: MemoryWorkspace, fs = createReadonlyWorkspaceFs(workspace)) {
  return (command: string, options: Partial<InspectionOptions> = {}) =>
    runWorkspaceInspectionCommand(workspace, command, { cwd: workspaceMountPoint, fs, ...options })
}

describe("@vite-hub/shell workspace inspection", () => {
  it.each([false, true])("runs controlled curl substitution with an injected driver: %s", async (injectDriver) => {
    const workspace = new MemoryWorkspace({})
    const fs = createReadonlyWorkspaceFs(workspace)
    const driver = createJustBashDriver({ fs })
    const exec = vi.spyOn(driver, "exec")
    const executeSourceRequest = vi.fn(async () => ({ content: "{\"status\":\"green\"}\n" }))

    await expect(runWorkspaceInspectionCommand(workspace, "echo \"status=$(curl https://portal.example.com/runtime/health | jq -r .status)\"", {
      commands: ["curl", "echo", "jq"],
      fs,
      networkGrants: { executeSourceRequest },
      driver: injectDriver ? driver : undefined,
    })).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "status=green\n",
    })
    expect(executeSourceRequest).toHaveBeenCalledExactlyOnceWith({
      method: "GET",
      url: "https://portal.example.com/runtime/health",
    })
    expect(exec).not.toHaveBeenCalled()
  })

  it.each([
    "curl https://portal.example.com/runtime/health",
    "cd . && curl https://portal.example.com/runtime/health",
    'echo "`curl https://portal.example.com/runtime/health`"',
    "cat <(curl https://portal.example.com/runtime/health)",
    "cat < <(curl https://portal.example.com/runtime/health)",
    "echo \"$('curl' https://portal.example.com/runtime/health)\"",
    'echo "$(cu"rl" https://portal.example.com/runtime/health)"',
  ])("routes controlled curl through Source grants with an injected driver: %s", async (command) => {
    const workspace = new MemoryWorkspace({})
    const fs = createReadonlyWorkspaceFs(workspace)
    const driver = createJustBashDriver({ fs })
    const exec = vi.spyOn(driver, "exec")
    const executeSourceRequest = vi.fn(async () => ({ content: "green\n" }))

    await expect(runWorkspaceInspectionCommand(workspace, command, {
      commands: ["cat", "curl", "echo"],
      fs,
      networkGrants: { executeSourceRequest },
      driver,
    })).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "green\n",
    })
    expect(executeSourceRequest).toHaveBeenCalledExactlyOnceWith({
      method: "GET",
      url: "https://portal.example.com/runtime/health",
    })
    expect(exec).not.toHaveBeenCalled()
  })

  it.each(["allowlist", "grant", "header"])("preserves curl %s denials inside substitution", async (denial) => {
    const workspace = new MemoryWorkspace({})
    const executeSourceRequest = vi.fn(async () => ({ content: "private" }))
    const flags = denial === "header" ? "-H 'Authorization: x' " : ""

    await expect(runWorkspaceInspectionCommand(workspace, `echo "$(curl ${flags}https://portal.example.com/runtime/health)"`, {
      commands: denial === "allowlist" ? ["echo"] : ["curl", "echo"],
      fs: createReadonlyWorkspaceFs(workspace),
      networkGrants: denial === "grant" ? undefined : { executeSourceRequest },
    })).resolves.toMatchObject({
      event: "policy_denied",
      stdout: expect.not.stringContaining("private"),
    })
    expect(executeSourceRequest).not.toHaveBeenCalled()
  })

  it("keeps substitution away from injected drivers without Source request grants", async () => {
    const workspace = new MemoryWorkspace({})
    const fs = createReadonlyWorkspaceFs(workspace)
    const driver = createJustBashDriver({ fs })
    const exec = vi.spyOn(driver, "exec")

    await expect(runWorkspaceInspectionCommand(workspace, "echo \"$(curl https://portal.example.com/runtime/health)\"", {
      commands: ["curl", "echo"],
      fs,
      driver,
    })).resolves.toMatchObject(substitutionDenied)
    expect(exec).not.toHaveBeenCalled()
  })

  it.each([
    'cat "$(pwd)/README.md"',
    'cat "`pwd`/README.md"',
    "cat <(pwd)",
    'echo "$(printf curl)"',
    'echo "$(pwd)" # curl',
    "echo \"$(echo '$(curl https://portal.example.com/runtime/health)')\"",
  ])("preserves injected driver substitution denial with Source grants: %s", async (command) => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n" })
    const fs = createReadonlyWorkspaceFs(workspace)
    const driver = createJustBashDriver({ fs })
    const exec = vi.spyOn(driver, "exec")
    const executeSourceRequest = vi.fn(async () => ({ content: "private" }))

    await expect(runWorkspaceInspectionCommand(workspace, command, {
      commands: ["cat", "curl", "echo", "printf", "pwd"],
      fs,
      networkGrants: { executeSourceRequest },
      driver,
    })).resolves.toMatchObject(substitutionDenied)
    expect(exec).not.toHaveBeenCalled()
    expect(executeSourceRequest).not.toHaveBeenCalled()
  })

  it("preserves an infinite output limit", async () => {
    const workspace = new MemoryWorkspace({
      "large.txt": "x".repeat(30_001),
    })

    await expect(runWorkspaceInspectionCommand(workspace, "cat large.txt", {
      commands: ["cat"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
      maxOutputLength: Number.POSITIVE_INFINITY,
    })).resolves.toMatchObject({
      outputTruncated: false,
      stdout: "x".repeat(30_001),
    })
  })

  it.each([0, 8])("bounds both streams of inspection feedback to %s characters", async (maxOutputLength) => {
    const workspace = new MemoryWorkspace({ "models/orders.sql": "select * from orders\n" })

    const options = {
      broadSearchPaths: ["models"],
      commands: ["rg"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
    }
    const unlimited = await runWorkspaceInspectionCommand(workspace, "rg missing models", {
      ...options,
      maxOutputLength: Number.POSITIVE_INFINITY,
    })
    await expect(runWorkspaceInspectionCommand(workspace, "rg missing models", {
      ...options,
      maxOutputLength,
    })).resolves.toMatchObject({
      outputTruncated: true,
      stderr: `${unlimited.stderr.slice(0, maxOutputLength)}\n[output truncated to ${maxOutputLength} characters]\n`,
      stdout: `${unlimited.stdout.slice(0, maxOutputLength)}\n[output truncated to ${maxOutputLength} characters]\n`,
      workspaceGuardrail: { kind: "broad_search" },
    })
  })

  it("bounds no-match feedback after runtime execution", async () => {
    const workspace = new MemoryWorkspace({ "models/orders.sql": "select * from orders\n" })

    await expect(runWorkspaceInspectionCommand(workspace, "rg missing models/orders.sql", {
      broadSearchPaths: ["/workspace/models"],
      commands: ["rg"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
      maxOutputLength: 0,
    })).resolves.toMatchObject({
      outputTruncated: true,
      stdout: "\n[output truncated to 0 characters]\n",
      workspaceGuardrail: { kind: "no_match" },
    })
  })

  it.each([
    "rm README.md <<EOF | cat README.md\nhi\nEOF",
    "rm README.md <<EOF && cat README.md\nhi\nEOF",
    "cat () { rm README.md; }; cat README.md",
    "cat README.md # note \\\nrm README.md",
    "cat <<EOF\nit's\nEOF\ncat README.md # note \\\nrm README.md",
    "cat <<'E\"'\nE\"\ncat README.md # note \\\nrm README.md",
  ])("checks every statement in %j before a driver runs it", async (command) => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n" })
    const exec = vi.fn(async (command: string) => ({ command, event: "command_finished" as const, exitCode: 0, stderr: "", stdout: "" }))

    const fs = createReadonlyWorkspaceFs(workspace)

    await expect(runWorkspaceInspectionCommand(workspace, command, {
      commands: ["cat"],
      cwd: workspaceMountPoint,
      fs,
      driver: { ...createJustBashDriver({ fs }), exec },
    })).resolves.toMatchObject({ event: "policy_denied" })
    expect(exec).not.toHaveBeenCalled()
  })

  it.each([
    `! cd ${workspaceMountPoint} || rg needle .`,
    `! cat README.md | cd ${workspaceMountPoint} || rg needle .`,
  ])("keeps negation in conditional branch checks for %j", async (command) => {
    const workspace = new MemoryWorkspace({ "README.md": "needle\n" })

    await expect(runWorkspaceInspectionCommand(workspace, command, {
      commands: ["cat", "rg"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
    })).resolves.toMatchObject({ event: "policy_denied" })
  })

  it("reads heredoc bodies as data, not comments", async () => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n" })

    const inspect = inspector(workspace)
    await expect(inspect("cat <<'EOF'\n# note \\\nhi\nEOF", { commands: ["cat"] })).resolves.toMatchObject({ exitCode: 0, stdout: "# note \\\nhi\n" })

    await expect(inspect("cat <<'E\"'\nE\"\ncat README.md", { commands: ["cat"] })).resolves.toMatchObject({ exitCode: 0, stdout: "# Docs\n" })
  })

  it.each([
    { operator: "<<", indent: "" },
    { operator: "<<-", indent: "\t" },
  ])("requires a closing delimiter for $operator heredocs", async ({ operator, indent }) => {
    const workspace = new MemoryWorkspace({})
    const options = {
      commands: ["cat"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
    }

    for (const body of ["", "body\n"]) {
      const command = `cat ${operator}EOF\n${body ? indent + body : ""}`
      await expect(runWorkspaceInspectionCommand(workspace, `${command}${indent}EOF`, options))
        .resolves.toMatchObject({ exitCode: 0, stdout: body })
      await expect(runWorkspaceInspectionCommand(workspace, command, options))
        .resolves.toMatchObject({ event: "policy_denied", exitCode: 126 })
    }
  })

  it("removes backslash escapes from unquoted words before path checks", async () => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n" })

    await expect(runWorkspaceInspectionCommand(workspace, "cat READ\\ME.md", {
      commands: ["cat"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
    })).resolves.toMatchObject({ exitCode: 0, stdout: "# Docs\n" })
  })

  it("runs workspace inspection through the real shell runtime", async () => {
    const workspace = new MemoryWorkspace({
      ".secret": "hidden\n",
      "README.md": "# Docs\n",
      "models/customers.sql": "select * from customers\n",
      "models/orders.sql": "select * from orders\n",
    })
    const fs = createReadonlyWorkspaceFs(workspace)
    const inspect = inspector(workspace, fs)

    const cases: Array<[string, Partial<InspectionOptions>, Record<string, unknown>]> = [
      ["# note \\\nrm README.md", { commands: ["cat"] }, { event: "policy_denied" }],
      ["echo ok\nrm README.md\nif", { commands: ["echo"] }, { event: "policy_denied" }],
      ["# note\ncat README.md", { commands: ["cat"] }, { exitCode: 0, stdout: "# Docs\n" }],
      ["if true; then rm README.md; fi", { commands: ["rm"], driver: createJustBashDriver({ fs }) }, { event: "policy_denied" }],
      ["cat README.md && pwd", { commands: ["cat", "pwd"] }, { exitCode: 0, stdout: "# Docs\n/workspace\n" }],
      ["cat README.md", {}, { exitCode: 0, stdout: "# Docs\n" }],
      ["if true; then cat README.md; fi", { commands: ["cat"] }, { exitCode: 0, stdout: "# Docs\n" }],
      ["cat README.md | wc -l", { commands: ["cat", "wc"] }, { exitCode: 0, stdout: "1\n" }],
      ["ls -la models", { commands: ["ls"] }, { exitCode: 0, stdout: expect.stringContaining("customers.sql") }],
      ["ls .", { commands: ["ls"] }, { exitCode: 0, stdout: "README.md\nmodels\n" }],
      ["ls -a .", { commands: ["ls"] }, { exitCode: 0, stdout: ".\n..\n.secret\nREADME.md\nmodels\n" }],
      ["ls -d models", { commands: ["ls"] }, { exitCode: 0, stdout: "models\n" }],
      ["ls *.md", { commands: ["ls"] }, { exitCode: 0, stdout: "README.md\n" }],
      ["cat", { commands: ["cat"] }, { exitCode: 0, stdout: "" }],
      ["find . -type f -name '*.sql'", { commands: ["find"] }, searchTooBroad],
      ["find . -maxdepth 1", { commands: ["find"] }, searchTooBroad],
      ["find . -maxdepth 2 -name '*customer*'", { commands: ["find"] }, searchTooBroad],
      ["wc -l", { commands: ["wc"] }, { exitCode: 0, stdout: "0\n" }],
      ["rg orders models", { commands: ["rg"] }, { exitCode: 0, stdout: "models/orders.sql:1:select * from orders\n" }],
      ["rg -n orders models", { commands: ["rg"] }, { exitCode: 0, stdout: "models/orders.sql:1:select * from orders\n" }],
      ["rg --type sql orders models", { commands: ["rg"] }, noMountOrSearchError],
      ["rg --type=sql orders models", { commands: ["rg"] }, noMountOrSearchError],
      ["rg --iglob '*.sql' orders models", { commands: ["rg"] }, noMountOrSearchError],
      ["rg --max-filesize 50K customers models", { commands: ["rg"] }, { exitCode: 0, stdout: "models/customers.sql:1:select * from customers\n" }],
      ["rg --ignore-file .rgignore customers models", { commands: ["rg"] }, noMountOrSearchError],
      ["rg --ignore-file=.rgignore customers models", { commands: ["rg"] }, noMountOrSearchError],
      ["rg --max-depth 1 customers models", { commands: ["rg"] }, noMountOrSearchError],
      ["rg --max-depth=1 customers models", { commands: ["rg"] }, noMountOrSearchError],
      ["rg '&&' models", { commands: ["rg"] }, { exitCode: 1, stdout: expect.not.stringContaining("Workspace search is too broad") }],
      ["grep -ri customer models | head -n 1", { commands: ["grep", "head"] }, { exitCode: 0, stdout: "models/customers.sql:select * from customers\n" }],
      ["head -c 6 README.md", { commands: ["head"] }, { exitCode: 0, stdout: "# Docs" }],
      ["tail -c 6 README.md", { commands: ["tail"] }, { exitCode: 0, stdout: " Docs\n" }],
      ["find -L models -name '*.sql'", { commands: ["find"] }, { exitCode: 1, stdout: "" }],
      ["grep -ri customer . | grep -v orders | head -n 1", { commands: ["grep", "head"] }, searchTooBroad],
      ["rg customer|orders models", { commands: ["rg"] }, searchTooBroad],
      ["rg customer forecasting-engine", { broadSearchPaths: ["forecasting-engine", "ingestion"], commands: ["rg"] }, searchTooBroad],
      ["cat missing/README.md", { commands: ["cat"] }, { exitCode: 0, stdout: expect.stringContaining("Workspace path is not mounted: missing/README.md") }],
      ["cat README.md", { commands: ["cat"], cwd: "/workspace/models" }, { exitCode: 0, stdout: expect.stringContaining("Workspace path is not mounted: models/README.md") }],
      ["cat orders.sql", { commands: ["cat"], cwd: "/workspace/models" }, { exitCode: 0, stdout: "select * from orders\n" }],
      ["cd /workspace && rg orders models", { commands: ["cd", "rg"] }, { exitCode: 0, stdout: "models/orders.sql:1:select * from orders\n" }],
      ["cd /workspace && cat README.md", { commands: ["cat", "cd"], cwd: "/workspace/models" }, { exitCode: 0, stdout: "# Docs\n" }],
      ["cd && cat README.md", { commands: ["cat", "cd"], cwd: "/workspace/models" }, { exitCode: 0, stdout: "# Docs\n" }],
      ["cd models; cat orders.sql", { commands: ["cat", "cd"] }, { exitCode: 0, stdout: expect.stringContaining("select * from orders") }],
      ["cd models && cat missing.sql", { commands: ["cat", "cd"] }, { exitCode: 0, stdout: expect.stringContaining("Workspace path is not mounted: models/missing.sql") }],
      ["cd models && rg orders .", { commands: ["cd", "rg"] }, { exitCode: 0, stdout: "./orders.sql:1:select * from orders\n" }],
      ["cd models; rg orders .", { commands: ["cd", "rg"] }, { exitCode: 0, stdout: "./orders.sql:1:select * from orders\n" }],
      ["cd models\nrg orders .", { commands: ["cd", "rg"] }, { exitCode: 0, stdout: "./orders.sql:1:select * from orders\n" }],
      ["cd models && find -name '*.sql'", { commands: ["cd", "find"] }, { exitCode: 0, stdout: expect.not.stringContaining("Workspace search is too broad") }],
      ["find -name '*.sql'", { commands: ["find"], cwd: "/workspace/models" }, { exitCode: 0, stdout: expect.not.stringContaining("Workspace search is too broad") }],
      ["find -- models -name '*.sql'", { commands: ["find"] }, { exitCode: 0, stdout: expect.not.stringContaining("Workspace search is too broad") }],
      ["find -name '*.sql'", { commands: ["find"], cwd: `${workspaceMountPoint}/models` }, { exitCode: 0, stdout: "./customers.sql\n./orders.sql\n" }],
      ["find /workspace/models -name '*.sql'", { commands: ["find"], cwd: `${workspaceMountPoint}/models` }, { exitCode: 0, stdout: "/workspace/models/customers.sql\n/workspace/models/orders.sql\n" }],
      ["find *.md -name README.md", { commands: ["find"] }, { exitCode: 0, stdout: "README.md\n" }],
      ["find models -name", { commands: ["find"] }, { exitCode: 1, stderr: expect.stringContaining("missing argument to `-name'") }],
      ["rg customers models && wc -l models/customers.sql", { commands: ["rg", "wc"] }, { exitCode: 0, stdout: "models/customers.sql:1:select * from customers\n1 models/customers.sql\n" }],
      ["rg customers models || cat missing.sql", { commands: ["cat", "rg"] }, { exitCode: 0, stdout: "models/customers.sql:1:select * from customers\n" }],
      ["rg missing models && cat missing.sql", { commands: ["cat", "rg"] }, { exitCode: 1, stdout: "" }],
      ["rg customers models || grep -v customer", { commands: ["grep", "rg"] }, searchTooBroad],
      ["cd missing || cat README.md", { commands: ["cat", "cd"] }, { exitCode: 0, stdout: "# Docs\n" }],
      ["cat missing.md || cat README.md", { commands: ["cat"] }, { exitCode: 0, stdout: "# Docs\n" }],
      ["cd README.md || rg customer .", { commands: ["cd", "rg"] }, searchTooBroad],
      ["cd models || cat README.md", { commands: ["cat", "cd"] }, { exitCode: 0, stdout: "" }],
      ["cd models || cat missing.sql", { commands: ["cat", "cd"] }, { exitCode: 0, stdout: "" }],
      ["cd models || cat missing.sql || cat missing-again.sql", { commands: ["cat", "cd"] }, { exitCode: 0, stdout: "" }],
      ["cd missing && cat README.md", { commands: ["cat", "cd"] }, { exitCode: 1, stdout: "" }],
      ["cd missing && cat missing/one.md && cat missing/two.md", { commands: ["cat", "cd"] }, { exitCode: 1, stdout: "" }],
      ["pwd && ls models", { commands: ["pwd", "ls"] }, { exitCode: 0, stdout: "/workspace\ncustomers.sql\norders.sql\n" }],
      ["f=models/orders.sql; cat \"$f\"", { commands: ["cat"] }, { exitCode: 0, stdout: expect.stringContaining("select * from orders") }],
      ["cat \"$missing\"", { commands: ["cat"] }, noMountError],
      ["find models -type d -name \"forecast*\" | xargs -I {} rg -i \"class.*Forecast\" {} || true", { commands: ["find", "rg"] }, { event: "policy_denied", exitCode: 126, stderr: expect.stringContaining("Unsupported workspace shell command: xargs"), stdout: expect.stringContaining("Available workspace commands") }],
    ]
    for (const [command, options, expected] of cases) {
      await expect(inspect(command, options), command).resolves.toMatchObject(expected)
    }

    const slowFs = createReadonlyWorkspaceFs(workspace)
    slowFs.readdirWithFileTypes = async () => await new Promise(() => {})
    await expect(inspect("ls models", { commands: ["ls"], fs: slowFs, timeout: 20 })).resolves.toMatchObject({
      event: "command_timed_out",
      exitCode: null,
      stderr: expect.stringContaining("Workspace shell command timed out after 20ms"),
      timedOut: true,
    })

    await expect(inspect("rg orders models > search.txt", { commands: ["rg"], fs: createWritableWorkspaceFs(workspace) })).resolves.toMatchObject({ exitCode: 0, stdout: "" })
    await expect(workspace.readFile("search.txt")).resolves.toBe("models/orders.sql:1:select * from orders\n")
  })

  it("handles workspace inspection preflight parser edge cases", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
      "models/customers.sql": "select * from customers\n",
      "models/orders.sql": "select * from orders\nwhere id is not null\n",
      "flags.txt": "-foo\n",
      "patterns.txt": "customer\n",
    })
    const fs = createReadonlyWorkspaceFs(workspace)
    const inspect = inspector(workspace, fs)

    const writeCases: Array<[string, Partial<InspectionOptions>, Record<string, unknown>, string, string]> = [
      ["rg orders models > search.txt", { commands: ["rg"] }, { exitCode: 0, stdout: "" }, "search.txt", "models/orders.sql:1:select * from orders\n"],
      ["rg orders models >attached-search.txt", { commands: ["rg"] }, { exitCode: 0, stdout: "" }, "attached-search.txt", "models/orders.sql:1:select * from orders\n"],
      ["rg missing models 2>attached-error.txt", { commands: ["rg"] }, { exitCode: 1, stdout: "" }, "attached-error.txt", ""],
    ]
    for (const [command, options, expected, file, content] of writeCases) {
      await expect(inspect(command, { ...options, fs: createWritableWorkspaceFs(workspace) }), command).resolves.toMatchObject(expected)
      await expect(workspace.readFile(file)).resolves.toBe(content)
    }

    const cases: Array<[string, Partial<InspectionOptions>, Record<string, unknown>]> = [
      ["grep > grep-output.txt customer models/customers.sql", { commands: ["grep"], fs: createWritableWorkspaceFs(workspace) }, { exitCode: 0, ...noMountError }],
      ["find -L models -name '*.sql'", { commands: ["find"] }, { stdout: expect.not.stringContaining("Workspace search is too broad") }],
      ["rg orders models | grep -v customers", { commands: ["grep", "rg"] }, { exitCode: 0, stdout: "models/orders.sql:1:select * from orders\n" }],
      ["rg orders models | grep -r orders", { commands: ["grep", "rg"] }, searchTooBroad],
      ["rg orders models | grep -Ri orders", { commands: ["grep", "rg"] }, searchTooBroad],
      ["rg orders models | grep --directories=recurse orders", { commands: ["grep", "rg"] }, searchTooBroad],
      ["rg orders models | grep --directories recurse orders", { commands: ["grep", "rg"] }, searchTooBroad],
      ["cat README.md | grep -dread Docs", { commands: ["cat", "grep"] }, noMountOrSearchError],
      ["grep -e customer models/customers.sql", { commands: ["grep"] }, { exitCode: 0, stdout: "select * from customers\n" }],
      ["grep -T customer models/customers.sql", { commands: ["grep"] }, noMountOrSearchError],
      ["grep -ecustomer models/customers.sql", { commands: ["grep"] }, noMountOrSearchError],
      ["rg -eorders models", { commands: ["rg"] }, { exitCode: 0, stdout: "models/orders.sql:1:select * from orders\n" }],
      ["grep -- '-foo' flags.txt", { commands: ["grep"] }, noMountError],
      ["rg -- '-foo' flags.txt", { commands: ["rg"] }, noMountError],
      ["grep -f patterns.txt models/customers.sql", { commands: ["grep"] }, noMountOrSearchError],
      ["grep --file=patterns.txt models/customers.sql", { commands: ["grep"] }, noMountOrSearchError],
      ["grep --exclude-dir node_modules customer models", { commands: ["grep"] }, noMountError],
      ["rg --pre cat orders models", { commands: ["rg"] }, noMountError],
      ["cat README.md | grep Docs -", { commands: ["cat", "grep"] }, { stderr: expect.not.stringContaining("Workspace path is not mounted"), stdout: "# Docs\n" }],
      ["cat README.md | grep --regexp -r", { commands: ["cat", "grep"] }, { stderr: expect.not.stringContaining("Workspace search is too broad"), stdout: expect.not.stringContaining("Workspace search is too broad") }],
      ["cat -- README.md && ls models", { commands: ["cat", "ls"] }, { exitCode: 0, stdout: "# Docs\ncustomers.sql\norders.sql\n" }],
      ["ls -I node_modules models", { commands: ["ls"] }, noMountError],
      ["ls --ignore node_modules models", { commands: ["ls"] }, noMountError],
      ["ls -A missing-dir", { commands: ["ls"] }, { stdout: expect.stringContaining("Workspace path is not mounted: missing-dir") }],
      ["cat -n missing.md", { commands: ["cat"] }, { stdout: expect.stringContaining("Workspace path is not mounted: missing.md") }],
      ["cat ./orders.sql", { commands: ["cat"], cwd: "/workspace/models" }, { exitCode: 0, stdout: "select * from orders\nwhere id is not null\n" }],
      ["rg missing .", { commands: ["rg"], cwd: "/workspace/models" }, { exitCode: 1, stdout: "" }],
      ["rg missing models && rg missing .", { commands: ["rg"] }, { exitCode: 126, stdout: expect.stringContaining("Workspace search is too broad") }],
      ["head --lines 1 missing/README.md", { commands: ["head"] }, { exitCode: 0, stdout: expect.stringContaining("Workspace path is not mounted: missing/README.md") }],
      ["cat missing.md && pwd", { commands: ["cat", "pwd"] }, { stdout: expect.stringContaining("Workspace path is not mounted: missing.md") }],
      ["cat README.md", { maxOutputLength: 0 }, { event: "command_finished", outputTruncated: true, stdout: "\n[output truncated to 0 characters]\n" }],
    ]
    for (const [command, options, expected] of cases) {
      await expect(inspect(command, options), command).resolves.toMatchObject(expected)
    }
  })

  it("honors an explicit zero timeout", async () => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n", "models/orders.sql": "select 1\n" })
    const slowFs = createReadonlyWorkspaceFs(workspace)
    slowFs.readdirWithFileTypes = async () => await new Promise(() => {})

    await expect(runWorkspaceInspectionCommand(workspace, "ls models", {
      commands: ["ls"],
      cwd: workspaceMountPoint,
      fs: slowFs,
      timeout: 0,
    })).resolves.toMatchObject({
      event: "command_timed_out",
      timedOut: true,
      stderr: expect.stringContaining("timed out after 0ms"),
    })
  })

  it("rejects promptly when caller cancellation interrupts an ignored preflight signal", async () => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n" })
    const slowFs = createReadonlyWorkspaceFs(workspace)
    slowFs.exists = async () => await new Promise(() => {})
    const controller = new AbortController()
    const promise = runWorkspaceInspectionCommand(workspace, "cat README.md", {
      commands: ["cat"],
      cwd: workspaceMountPoint,
      fs: slowFs,
      signal: controller.signal,
      timeout: 1_000,
    })
    controller.abort(new Error("cancelled"))
    await expect(promise).rejects.toThrow("cancelled")
  })

  it("stats each cd target only once during preflight", async () => {
    const workspace = new MemoryWorkspace({
      "models/orders.sql": "select 1\n",
    })
    const fs = createReadonlyWorkspaceFs(workspace)
    const statSpy = vi.spyOn(fs, "stat")

    await expect(runWorkspaceInspectionCommand(workspace, "cd models && cat missing.sql", {
      commands: ["cat", "cd"],
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      exitCode: 0,
      workspaceGuardrail: { kind: "missing_path", path: "models/missing.sql" },
    })
    expect(statSpy).toHaveBeenCalledTimes(1)
    expect(statSpy).toHaveBeenCalledWith("models")
  })

  it("checks segment paths in parallel and reports the first missing path in argument order", async () => {
    const workspace = new MemoryWorkspace({ "present.txt": "ok\n" })
    const fs = createReadonlyWorkspaceFs(workspace)
    const started: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    fs.exists = vi.fn(async (path: string) => {
      started.push(path)
      if (path === "first-missing.txt") {
        await firstGate
        return false
      }
      if (path === "second-missing.txt") {
        releaseFirst()
        return false
      }
      return path === "present.txt"
    })

    await expect(runWorkspaceInspectionCommand(workspace, "cat present.txt first-missing.txt second-missing.txt", {
      commands: ["cat"],
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      exitCode: 0,
      workspaceGuardrail: { kind: "missing_path", path: "first-missing.txt" },
    })
    expect(started).toEqual(["present.txt", "first-missing.txt", "second-missing.txt"])
  })

  it("reports a missing path before an invalid argument in the same command", async () => {
    const workspace = new MemoryWorkspace({})
    await expect(runWorkspaceInspectionCommand(workspace, "cat missing.md ../outside", {
      fs: createReadonlyWorkspaceFs(workspace),
    })).resolves.toMatchObject({
      workspaceGuardrail: { kind: "missing_path", path: "missing.md" },
    })
  })

  it("limits lookups and stops scheduling paths at the first missing result", async () => {
    const workspace = new MemoryWorkspace({})
    const fs = createReadonlyWorkspaceFs(workspace)
    const paths = Array.from({ length: 64 }, (_, index) => `file-${index}.txt`)
    const exists = vi.spyOn(fs, "exists").mockImplementation(async path => path !== "file-1.txt")

    await expect(runWorkspaceInspectionCommand(workspace, `cat ${paths.join(" ")}`, { fs })).resolves.toMatchObject({
      workspaceGuardrail: { kind: "missing_path", path: "file-1.txt" },
    })
    expect(exists).toHaveBeenCalledTimes(17)
  })

  it("returns an earlier missing path without waiting for a later lookup", async () => {
    const workspace = new MemoryWorkspace({})
    const fs = createReadonlyWorkspaceFs(workspace)
    let rejectSlow!: (error: Error) => void
    const slow = new Promise<boolean>((_resolve, reject) => {
      rejectSlow = reject
    })
    fs.exists = async path => path === "slow.txt" ? slow : false
    try {
      await expect(runWorkspaceInspectionCommand(workspace, "cat missing.txt slow.txt", {
        fs,
        timeout: 500,
      })).resolves.toMatchObject({
        workspaceGuardrail: { kind: "missing_path", path: "missing.txt" },
      })
    }
    finally {
      rejectSlow(new Error("Lookup failed"))
    }
  })

  it("keeps broad-search precedence over missing-path across segments without calling fs.exists", async () => {
    const workspace = new MemoryWorkspace({ "models/orders.sql": "select 1\n" })
    const fs = createReadonlyWorkspaceFs(workspace)
    const existsSpy = vi.spyOn(fs, "exists")
    const statSpy = vi.spyOn(fs, "stat")

    for (const command of [
      "cat missing.md && rg needle .",
      "cat missing.md; rg needle .",
      "cd models && cat missing.sql && rg needle /workspace",
    ]) {
      existsSpy.mockClear()
      statSpy.mockClear()
      await expect(runWorkspaceInspectionCommand(workspace, command, {
        commands: ["cat", "cd", "rg"],
        cwd: workspaceMountPoint,
        fs,
      }), command).resolves.toMatchObject({
        ...searchTooBroad,
        workspaceGuardrail: { kind: "broad_search" },
      })
      expect(existsSpy).not.toHaveBeenCalled()
      if (command.startsWith("cd models")) expect(statSpy).toHaveBeenCalledTimes(1)
    }

    await expect(runWorkspaceInspectionCommand(workspace, "cat missing.md; cd ../outside", {
      commands: ["cat", "cd"],
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      exitCode: 0,
      workspaceGuardrail: { kind: "missing_path", path: "missing.md" },
    })
  })

})
