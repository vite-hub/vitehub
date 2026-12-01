#!/usr/bin/env node
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number)

if (major < 24 || (major === 24 && minor < 15)) {
  process.stderr.write(`[vitehub] ViteHub needs Node.js 24.15 or later. This is Node.js ${process.versions.node}. Install a newer Node.js, then run the command again.\n`)
  process.exitCode = 1
}
else {
  const { runViteHubCliEntrypoint } = await import("@vite-hub/cli")
  runViteHubCliEntrypoint({ args: ["init", ...process.argv.slice(2)] })
}
