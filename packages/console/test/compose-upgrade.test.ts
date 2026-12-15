import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

import { afterAll, afterEach, expect, it } from "vitest"

const script = resolve(import.meta.dirname, "../scripts/upgrade.mjs")
const previous = `example.com/console@sha256:${"a".repeat(64)}`
const candidate = `example.com/console@sha256:${"b".repeat(64)}`
const root = mkdtempSync(resolve(tmpdir(), "console-compose-"))

afterAll(() => rmSync(root, { recursive: true, force: true }))
afterEach(() => rmSync(resolve(root, "backup"), { recursive: true, force: true }))

function run(fault = "", image = candidate) {
  writeFileSync(resolve(root, "docker"), `#!/bin/sh
set -eu
echo "$*" >> calls
new=$([ "$VITEHUB_CONSOLE_IMAGE" = "$CANDIDATE" ] && echo new || echo old)
case "$*" in
  'compose ps '*) echo console ;;
  'container inspect '*)
    active=$(cat active)
    running=true; [ "$FAULT" != stopped ] || [ "$active" = old ] || running=false
    id=console; [ "$FAULT" != stale ] || id=another
    echo '[{"Id":"'"$id"'","Image":"'"$active"'","State":{"Running":'"$running"'},"Mounts":[{"Type":"volume","Name":"original","Destination":"/data","RW":true}],"Config":{"Env":["BETTER_AUTH_SECRET=private-value","VITEHUB_CONSOLE_SECRET=private-value"]}}]' ;;
  'image inspect '*)
    if [ "$3" = "$CANDIDATE" ]; then ref=$CANDIDATE; id=new; else ref=$PREVIOUS; id=old; fi
    echo '[{"Id":"'"$id"'","RepoDigests":["'"$ref"'"],"Config":{"Env":["VITEHUB_BUILD_COMMIT='"$id"'"]}}]' ;;
  'compose config '*)
    volume=original; [ "$FAULT" != volume ] || volume=other
    approval=""; [ "$FAULT" != approval ] || approval=',"VITEHUB_DATABASE_ALLOW_DATA_LOSS":"default:reviewed"'
    echo '{"name":"example","services":{"console":{"image":"'"$VITEHUB_CONSOLE_IMAGE"'","environment":{"BETTER_AUTH_SECRET":"private-value","VITEHUB_CONSOLE_SECRET":"private-value"'"$approval"'},"volumes":[{"type":"volume","source":"data","target":"/data"}]}},"volumes":{"data":{"name":"'"$volume"'"}}}' ;;
  *upgrade-check.mjs)
    if [ "$FAULT" = check ]; then echo '{"ok":false,"blocked":["blocked-migration"]}'; exit 1; fi
    echo '{"ok":true,"commit":"new","blocked":[]}' ;;
  *'tar -cf '*) [ "$FAULT" != backup ] && cp data backup/data.tar ;;
  *'tar -x'*) cp backup/data.tar data ;;
  *'sha256sum '*) [ "$FAULT" != corrupt ] ;;
  'compose up '*) if [ "$FAULT" = create ] && [ "$new" = new ]; then exit 1; fi; echo "$new" > active ;;
  'compose start '*) if [ "$new" = new ]; then echo migrated > data; fi ;;
  'exec '*) id=$(cat active); if [ "$FAULT" = health ] && [ "$id" = new ]; then id=wrong; fi; echo '{"ok":true,"commit":"'"$id"'"}' ;;
  'stop '*|'start '*|'ps '*|'compose stop '*) ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 })
  writeFileSync(resolve(root, "calls"), "")
  if (image !== "--rollback") {
    writeFileSync(resolve(root, "active"), "old")
    writeFileSync(resolve(root, "data"), "original")
  }
  const result = spawnSync(process.execPath, [script, image, "backup", ...(fault === "traffic" ? [] : ["--drained"])], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAULT: fault, VITEHUB_DATABASE_ALLOW_DATA_LOSS: "1", VITEHUB_CONSOLE_IMAGE: previous, PREVIOUS: previous, CANDIDATE: candidate },
  })
  const read = (file: string) => readFileSync(resolve(root, file), "utf8").trim()
  expect(result.stdout + result.stderr).not.toContain("private-value")
  return { active: read("active"), data: read("data"), calls: read("calls"), status: result.status, error: result.stderr, output: result.stdout }
}

it("checks twice, preserves the external backup and rolls back on request", () => {
  const update = run()
  expect(update.status, update.error).toBe(0)
  expect(update.calls.match(/upgrade-check\.mjs/g)).toHaveLength(2)
  expect(update.calls).not.toContain("VITEHUB_DATABASE_ALLOW_DATA_LOSS")
  expect(update).toMatchObject({ active: "new", data: "migrated" })
  expect(run("stopped", "--rollback")).toMatchObject({ active: "old", data: "original", status: 0 })
})

it("passes only the Compose service's migration approval to both checks", () => {
  const update = run("approval")
  expect(update.status, update.error).toBe(0)
  const checks = update.calls.split("\n").filter(call => call.includes("upgrade-check.mjs"))
  expect(checks).toHaveLength(2)
  for (const call of checks) {
    expect(call).toContain("--env VITEHUB_DATABASE_ALLOW_DATA_LOSS=default:reviewed")
    expect(call).not.toMatch(/private-value|SECRET|--env-file/)
  }
})

it.each(["volume", "check", "tag", "traffic"])("refuses a bad %s before stopping", (fault) => {
  const failure = run(fault, fault === "tag" ? "example.com/console:latest" : candidate)
  expect(failure.status).toBe(1)
  expect(failure.calls).not.toMatch(/stop |compose up /)
  if (fault === "check") expect(failure.output).toContain("blocked-migration")
})

it("restarts the original container if the backup fails", () => {
  const failure = run("backup")
  expect(failure.status).toBe(1)
  expect(failure.calls).toContain("start console")
  expect(failure.calls).not.toContain("compose up ")
})

it("restores the original volume and image when the candidate serves the wrong commit", () => {
  const failure = run("health")
  expect(failure.calls).toContain("tar -x")
  expect(failure).toMatchObject({ active: "old", data: "original", status: 1 })
})


it.each(["stale", "corrupt"])("refuses a %s backup before stopping the service", (fault) => {
  expect(run().status).toBe(0)
  const failure = run(fault, "--rollback")
  expect(failure.status).toBe(1)
  expect(failure.calls).not.toContain("compose stop")
})

it("recovers without replacing the data when Compose cannot create the candidate", () => {
  const failure = run("create")
  expect(failure.calls).not.toContain("tar -x")
  expect(failure).toMatchObject({ active: "old", data: "original", status: 1 })
})
