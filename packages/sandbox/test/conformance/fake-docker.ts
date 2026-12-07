export function fakeDocker(folder: string): string {
  return `#!/usr/bin/env node
const { spawn } = require("node:child_process")
const { writeFileSync, writeSync } = require("node:fs")
const root = ${JSON.stringify(folder)}
const rewrite = value => value.replace(/(^|[\\s'"=:])\\/vitehub(?=[\\/\\s'"]|$)/g, "$1" + root + "/vitehub").replaceAll("corepack enable", "true")
const argv = process.argv.slice(2)
if (argv[0] === "version") writeSync(1, "29.1.3\\n")
if (argv[0] === "info") writeSync(1, JSON.stringify({ KernelVersion: "6.8.0-generic", OSType: "linux", OperatingSystem: "Ubuntu 24.04", SecurityOptions: [] }))
if (argv[0] === "run" && argv.some(arg => arg.endsWith("-broker"))) {
  const rules = JSON.parse(process.env.VITEHUB_BROKER_RULES)
  const secrets = rules.secrets.map((secret, index) => ({ ...secret, value: process.env["VITEHUB_BROKER_SECRET_" + index] }))
  writeFileSync(root + "/broker.json", JSON.stringify(secrets))
}
if (argv[0] === "exec" && argv.some(arg => arg.endsWith("-broker"))) {
  writeSync(1, "-----BEGIN CERTIFICATE-----\\nfake\\n-----END CERTIFICATE-----\\n")
  process.exit(0)
}
if (argv[0] !== "exec") process.exit(0)
const env = { ...process.env }
let cwd = root
let index = 1
while (argv[index].startsWith("-")) {
  const flag = argv[index]
  if (flag === "-i") index += 1
  else if (flag === "-u") index += 2
  else if (flag === "-w") {
    cwd = root + argv[index + 1]
    index += 2
  }
  else if (flag === "-e") {
    const entry = argv[index + 1]
    const split = entry.indexOf("=")
    const name = split === -1 ? entry : entry.slice(0, split)
    const value = split === -1 ? process.env[name] : entry.slice(split + 1)
    if (value !== undefined) env[name] = rewrite(value)
    index += 2
  }
  else process.exit(125)
}
const [command, ...args] = argv.slice(index + 1).map(rewrite)
const child = spawn(command, args, { cwd, env, stdio: "inherit" })
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 : 1)))
`
}
