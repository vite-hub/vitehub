import { describe, expect, it, vi } from "vitest"

import { createJustBashDriver } from "../src/providers/just-bash.ts"
import { usesWorkspaceNetworkGrant } from "../src/workspace/inspection.ts"
import { createReadonlyWorkspaceFs, workspaceMountPoint } from "../src/workspace/index.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"

describe("usesWorkspaceNetworkGrant", () => {
  it.each([
    "curl https://portal.example.com/runtime/health",
    '"c"url https://portal.example.com/runtime/health',
    "'c'u\"r\"l https://portal.example.com/runtime/health",
    "c\\url https://portal.example.com/runtime/health",
    "c\\\nurl https://portal.example.com/runtime/health",
    "$'\\x63url' https://portal.example.com/runtime/health",
    "$'\\143url' https://portal.example.com/runtime/health",
    "$\\\n'\\x63url' https://portal.example.com/runtime/health",
    'echo "$(cu"rl" https://portal.example.com/runtime/health)"',
    "cat <(c\\url https://portal.example.com/runtime/health)",
    "echo `\\$'\\x63url' https://portal.example.com/runtime/health`",
  ])("detects curl command in %j", async (command) => {
    await expect(usesWorkspaceNetworkGrant(command)).resolves.toBe(true)
  })

  it.each([
    "ls -la models",
    "cat README.md",
    "rg orders models",
    "wc -l models/customers.sql",
    "echo curl",
    'echo "$(printf curl)"',
    'echo "$(pwd)" # curl',
    "if then",
    'echo "unterminated',
    "cat <<EOF\nno closing tag",
  ])("returns false for non-curl or malformed command %j", async (command) => {
    await expect(usesWorkspaceNetworkGrant(command)).resolves.toBe(false)
  })

  it("stays stateless across malformed syntax and repeated calls", async () => {
    await expect(usesWorkspaceNetworkGrant("if then")).resolves.toBe(false)
    await expect(usesWorkspaceNetworkGrant('echo "unterminated')).resolves.toBe(false)
    await expect(usesWorkspaceNetworkGrant("curl https://portal.example.com/runtime/health")).resolves.toBe(true)
    await expect(usesWorkspaceNetworkGrant("ls models")).resolves.toBe(false)
    await expect(usesWorkspaceNetworkGrant("c\\url https://portal.example.com/runtime/health")).resolves.toBe(true)
  })
})

describe("createJustBashDriver reuse isolation", () => {
  it("isolates cwd, env, shell vars, readonly vars, functions, aliases, options, arrays, and directory stack across sequential execs", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
      "models/orders.sql": "select 1\n",
    })
    const driver = createJustBashDriver({
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
    })

    const mutate = await driver.exec(
      [
        "cd /workspace/models",
        "export LEAKED_EXPORT=yes",
        "LEAKED_LOCAL=123",
        "readonly LEAKED_RO=9",
        "leaked_fn() { echo leaked; }",
        "shopt -s expand_aliases",
        "alias leaked_alias='echo aliased'",
        "set -e",
        "pushd /workspace/models >/dev/null",
        "LEAKED_ARR=(a b c)",
        "echo \"$PER_CALL_ENV|$(pwd)\"",
      ].join("; "),
      { env: { PER_CALL_ENV: "first" } },
    )
    expect(mutate).toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "first|/workspace/models\n",
    })

    const next = await driver.exec(
      [
        "pwd",
        'echo "PWD=$PWD OLDPWD=$OLDPWD"',
        'echo "ENV=$PER_CALL_ENV|$LEAKED_EXPORT|$LEAKED_LOCAL|$LEAKED_RO"',
        "LEAKED_RO=writable; echo \"RO=$LEAKED_RO\"",
        "type leaked_fn >/dev/null 2>&1 && echo fn-leaked || echo fn-clean",
        "alias leaked_alias >/dev/null 2>&1 && echo alias-leaked || echo alias-clean",
        "shopt -q expand_aliases && echo shopt-leaked || echo shopt-clean",
        'echo "ARR=${LEAKED_ARR[*]}"',
        "dirs",
      ].join("; "),
      { env: { PER_CALL_ENV: "second" } },
    )
    expect(next).toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stderr: "",
      stdout: [
        "/workspace",
        "PWD=/workspace OLDPWD=/workspace",
        "ENV=second|||",
        "RO=writable",
        "fn-clean",
        "alias-clean",
        "shopt-clean",
        "ARR=",
        "/workspace",
        "",
      ].join("\n"),
    })

    const customCwd = await driver.exec('echo "$PWD|$OLDPWD"', { cwd: "/workspace/models" })
    expect(customCwd).toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "/workspace/models|/workspace/models\n",
    })
  })

  it("does not leak policyDenied across sequential or timed-out execs", async () => {
    const executeSourceRequest = vi.fn(async () => ({ content: "ok\n" }))
    const driver = createJustBashDriver({
      commands: ["curl", "echo", "sleep"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(new MemoryWorkspace({})),
      networkGrants: { executeSourceRequest },
    })

    await expect(driver.exec("curl -H 'Authorization: x' https://portal.example.com/health")).resolves.toMatchObject({
      event: "policy_denied",
      exitCode: 126,
    })
    await expect(driver.exec('echo "$(curl -H \'Authorization: x\' https://portal.example.com/health)"')).resolves.toMatchObject({
      event: "policy_denied",
      exitCode: 0,
    })
    await expect(driver.exec("curl https://portal.example.com/health")).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "ok\n",
    })
    await expect(driver.exec("sleep 1", { timeout: 10 })).resolves.toMatchObject({
      event: "command_timed_out",
      timedOut: true,
    })
    await expect(driver.exec("echo recovered")).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "recovered\n",
    })
    expect(executeSourceRequest).toHaveBeenCalledTimes(1)
  })

  it("isolates concurrent execs for env, cwd, shell variables, and policyDenied", async () => {
    const workspace = new MemoryWorkspace({
      "models/a.txt": "alpha\n",
      "models/b.txt": "beta\n",
    })
    const executeSourceRequest = vi.fn(async (req: { url: string }) => {
      await new Promise(resolve => setTimeout(resolve, 15))
      return { content: `ok:${req.url}\n` }
    })
    const driver = createJustBashDriver({
      commands: ["cat", "curl", "echo", "pwd"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
      networkGrants: { executeSourceRequest },
    })

    const results = await Promise.all([
      driver.exec("curl https://portal.example.com/one"),
      driver.exec("curl -H 'Authorization: x' https://portal.example.com/denied"),
      driver.exec('echo "$(curl -H \'Authorization: x\' https://portal.example.com/sub-denied)"'),
      driver.exec("curl https://portal.example.com/two"),
      driver.exec('cd /workspace/models; LOCAL_X=from-4; export ENV_X=4; echo "$TAG|$LOCAL_X|$ENV_X|$(pwd)"', {
        env: { TAG: "four" },
      }),
      driver.exec('echo "$TAG|$LOCAL_X|$ENV_X|$(pwd)|$(cat a.txt)"', {
        cwd: "/workspace/models",
        env: { TAG: "five" },
      }),
    ])

    expect(results[0]).toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "ok:https://portal.example.com/one\n",
    })
    expect(results[1]).toMatchObject({
      event: "policy_denied",
      exitCode: 126,
    })
    expect(results[2]).toMatchObject({
      event: "policy_denied",
      exitCode: 0,
    })
    expect(results[3]).toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "ok:https://portal.example.com/two\n",
    })
    expect(results[4]).toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "four|from-4|4|/workspace/models\n",
    })
    expect(results[5]).toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "five|||/workspace/models|alpha\n",
    })
    expect(executeSourceRequest).toHaveBeenCalledTimes(2)
  })
})
