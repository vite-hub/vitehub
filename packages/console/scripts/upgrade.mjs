import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const [, , target, directory, drained] = process.argv
const digest = /^[^\s@]+@sha256:[0-9a-f]{64}$/

function docker(args, image, optional = false) {
  const env = image ? { ...process.env, VITEHUB_CONSOLE_IMAGE: image } : process.env
  const result = spawnSync("docker", args, { encoding: "utf8", env })
  if (result.status === 0) return result.stdout.trim()
  if (optional) return
  throw new Error(`docker ${args.slice(0, 2).join(" ")} failed. Check Docker and the Compose project.`)
}

function release(image) {
  if (!digest.test(image)) throw new Error("Use a published Console image pinned by SHA-256 digest.")
  const inspect = ["image", "inspect", image]
  let output = docker(inspect, undefined, true)
  if (!output) {
    docker(["pull", "--quiet", image])
    output = docker(inspect)
  }
  const [info] = JSON.parse(output)
  const commit = info.Config.Env.find(key => key.startsWith("VITEHUB_BUILD_COMMIT="))?.split("=")[1]
  if (!info.RepoDigests.includes(image) || !commit) throw new Error("The Console image has no matching digest or build commit.")
  return { image, id: info.Id, commit }
}

function project(image) {
  const config = JSON.parse(docker(["compose", "config", "--format", "json"], image))
  const service = config.services.console
  const mount = service.volumes.find(entry => entry.target === "/data")
  const volume = config.volumes?.[mount?.source]?.name
  if (service.image !== image) throw new Error("Set the Compose console image from VITEHUB_CONSOLE_IMAGE.")
  if (mount?.type !== "volume" || !volume || mount.volume?.subpath || mount.read_only) throw new Error("The Console needs a named volume at /data.")
  return { name: config.name, volume, environment: service.environment }
}

function container(image, volume) {
  const id = docker(["compose", "ps", "--all", "-q", "console"], image)
  if (!id || id.includes("\n")) throw new Error("Expected one Console container.")
  const [info] = JSON.parse(docker(["container", "inspect", id]))
  const mount = info.Mounts.find(item => item.Destination === "/data")
  if (mount?.Type !== "volume" || !mount.RW || mount.Name !== volume) throw new Error("The Console does not use this Compose volume.")
  return info
}

function prepare({ image, id }, volume) {
  docker(["compose", "up", "--no-start", "--no-build", "--pull", "never", "--no-deps", "--force-recreate", "console"], image)
  const created = container(image, volume)
  if (created.Image !== id) throw new Error("Compose selected a different image.")
  return created.Id
}

function start({ image, id, commit }, volume) {
  docker(["compose", "start", "--wait", "--wait-timeout", "90", "console"], image)
  const running = container(image, volume)
  if (!running.State.Running || running.Image !== id) throw new Error("Compose did not start the expected image.")
  const health = JSON.parse(docker(["exec", running.Id, "node", "-e", `fetch("http://127.0.0.1:" + process.env.PORT + "/api/health", { signal: AbortSignal.timeout(5000) }).then(async r => { if (!r.ok) process.exit(1); console.log(await r.text()) })`]))
  if (!health.ok || health.commit !== commit) throw new Error("The Console health check did not confirm the expected commit.")
  console.log(`Healthy at ${commit}. Keep this pin in your Compose .env file before the next start:\nVITEHUB_CONSOLE_IMAGE=${image}`)
}

function check({ image, commit }, volume, approval) {
  const env = approval ? ["--env", `VITEHUB_DATABASE_ALLOW_DATA_LOSS=${approval}`] : []
  const result = spawnSync("docker", ["run", "--rm", "--network", "none", "--read-only", "-v", `${volume}:/data:ro`, ...env, image, "node", "upgrade-check.mjs"], { encoding: "utf8" })
  const report = result.stdout && JSON.parse(result.stdout)
  if (report) console.log(JSON.stringify(report))
  if (result.status !== 0 || !report?.ok || report.commit !== commit) throw new Error("The Console upgrade check failed.")
}

function run() {
  if (!directory || resolve(directory).includes(",") || drained !== "--drained" || process.argv.length !== 5) throw new Error("Drain traffic first. Usage: node upgrade.mjs <image@sha256:digest|--rollback> <backup-directory> --drained")
  const backup = resolve(directory)
  const file = resolve(backup, "console.json")
  const rollback = target === "--rollback"
  const saved = rollback ? JSON.parse(readFileSync(file, "utf8")) : undefined
  const next = release(rollback ? saved.image : target)
  const { name, volume, environment } = project(next.image)
  const current = container(next.image, volume)
  if (!rollback && !current.State.Running) throw new Error("Start the current Console before upgrading.")
  for (const key of ["BETTER_AUTH_SECRET", "VITEHUB_CONSOLE_SECRET"]) {
    if (!environment[key] || !current.Config.Env.includes(`${key}=${environment[key]}`)) throw new Error(`Keep the current ${key} in Compose.`)
  }
  const previous = rollback ? next : release(JSON.parse(docker(["image", "inspect", current.Image]))[0].RepoDigests[0])
  if (rollback && (saved.name !== name || saved.volume !== volume || saved.container !== current.Id)) throw new Error("This backup belongs to a different deployment.")
  if (!rollback && (previous.id !== current.Image || project(previous.image).volume !== volume)) throw new Error("Cannot recreate the previous deployment.")
  const archive = (mode, command) => docker([
    "run", "--rm", "--network", "none", "--read-only", "--user", "0:0",
    "-v", `${volume}:/data:${mode === "restore" ? "rw" : "ro"}`,
    "--mount", `type=bind,source=${backup},target=/backup${mode === "save" ? "" : ",readonly"}`,
    previous.image, "sh", "-ec", `cd /backup && ${command}`,
  ])
  const verify = "sha256sum -c data.sha256 && tar -tf data.tar >/dev/null"
  function stopped() {
    if (docker(["ps", "-q", "--filter", `volume=${volume}`])) throw new Error("Another container is using the Console volume.")
  }
  function restore() {
    docker(["compose", "stop", "console"], previous.image)
    stopped()
    archive("restore", `${verify} && find /data -mindepth 1 -delete && tar -xpf data.tar -C /data && tar -df data.tar -C /data`)
    prepare(previous, volume)
    start(previous, volume)
  }
  if (rollback) {
    archive("check", verify)
    return restore()
  }
  check(next, volume, environment.VITEHUB_DATABASE_ALLOW_DATA_LOSS)
  mkdirSync(backup, { mode: 0o700 })
  console.log(`Backing up ${volume} to ${backup}. Previous image: ${previous.image}`)
  try {
    docker(["stop", current.Id])
    stopped()
    archive("save", "tar -cf data.tar -C /data . && tar -df data.tar -C /data && sha256sum data.tar > data.sha256")
    check(next, volume, environment.VITEHUB_DATABASE_ALLOW_DATA_LOSS)
  }
  catch (error) {
    docker(["start", current.Id])
    throw error
  }
  try {
    const created = prepare(next, volume)
    writeFileSync(file, JSON.stringify({ image: previous.image, name, volume, container: created }))
  }
  catch (error) {
    prepare(previous, volume)
    start(previous, volume)
    throw error
  }
  try {
    start(next, volume)
  }
  catch (error) {
    console.error("Upgrade failed. Restoring the previous image and data.")
    restore()
    throw error
  }
}

try {
  run()
}
catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
