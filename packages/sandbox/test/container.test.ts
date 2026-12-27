import { execFileSync, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { createContainerRuntime } from "../src/internal/container.ts";
import { resolveSandbox } from "../src/internal/resolve.ts";
import type { ContainerSandboxOptions } from "../src/drivers/container.ts";
import { writeExecutable } from "./support/fs.ts";
import { openSession } from "./support/sandbox.ts";
import { tempRoot } from "./support/temp-root.ts";

const openContainer = (runtime: ContainerSandboxOptions) =>
  openSession({ runtime: { kind: "container", ...runtime } });

async function fakeDocker(options: { processes?: boolean; failSignals?: boolean; serverVersion?: string; serverInfo?: Record<string, unknown>; ps?: string; networks?: string } = {}) {
  const root = await tempRoot("vitehub-container-");
  const log = join(root, "calls.jsonl");
  const docker = await writeExecutable(root, "docker", `#!/usr/bin/env node
const { appendFileSync, mkdirSync, writeSync } = require("node:fs")
const { spawn } = require("node:child_process")
const argv = process.argv.slice(2)
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("VITEHUB_BROKER_SECRET_") || key === "GH_TOKEN" || key === "PROJECT_ENV"))
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, env }) + "\\n")
const pidRoot = ${JSON.stringify(join(root, "pids"))}
mkdirSync(pidRoot, { recursive: true })
const pidIndex = argv.findIndex(arg => arg.startsWith("/vitehub/.pids/"))
const script = argv[argv.indexOf("-c") + 1] || ""
const signal = script.includes("pid=$(cat")
if (argv[0] === "ps") writeSync(1, ${JSON.stringify(options.ps ?? "")})
if (argv[0] === "network" && argv[1] === "ls") writeSync(1, ${JSON.stringify(options.networks ?? "")})
if (argv[0] === "version") writeSync(1, ${JSON.stringify(options.serverVersion ?? "29.1.3")})
if (argv[0] === "info") writeSync(1, ${JSON.stringify(JSON.stringify(options.serverInfo ?? {
  KernelVersion: "6.8.0-51-generic",
  OSType: "linux",
  OperatingSystem: "Ubuntu 24.04.1 LTS",
  SecurityOptions: ["name=apparmor", "name=seccomp,profile=builtin", "name=cgroupns"],
}))})
if (${!!options.processes} && ((pidIndex >= 0 && argv[pidIndex + 1].includes("sleep 1")) || signal)) {
  if (signal && ${!!options.failSignals}) {
    writeSync(2, "signal exec failed")
    process.exit(1)
  }
  const args = argv.slice(argv.indexOf("-c")).map(arg => arg.replaceAll("/vitehub/.pids", pidRoot).replaceAll("/vitehub/workspace", ${JSON.stringify(root)}))
  setTimeout(() => {
    const child = spawn("sh", args, { detached: !signal, stdio: "inherit" })
    child.on("exit", (code, sig) => {
      if (signal) appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: ["signal-result", String(code)], env: {} }) + "\\n")
      process.exit(code ?? (sig ? 128 : 1))
    })
  }, signal ? 0 : 250)
} else {
  if (argv.join(" ").includes("socket.create_connection")) writeSync(1, "-----BEGIN CERTIFICATE-----\\nfake\\n-----END CERTIFICATE-----\\n")
  process.stdin.resume()
  process.stdin.on("end", () => process.exit(0))
}
`);
  return {
    docker,
    async calls() {
      return (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { argv: string[]; env: Record<string, string> });
    },
  };
}

describe("container Sandbox runtime", () => {
  it("is selected by kind and reports container isolation", async () => {
    const caged = await resolveSandbox({ runtime: { kind: "container", image: "node:24" } }, {});
    expect(caged.plan.runtime).toBe("container");
    expect(caged.plan.executionAuthority).toMatchObject({ credentials: "unknown", isolation: "container", network: "none" });

    const restricted = await resolveSandbox({
      runtime: {
        credentials: { GH_TOKEN: { hosts: ["api.github.com"], value: "secret" } },
        image: "node:24",
        kind: "container",
        networkPolicy: { allow: ["registry.npmjs.org"] },
      },
    }, {});
    expect(restricted.plan.executionAuthority).toMatchObject({ credentials: "provisioned", network: "restricted" });

    const open = await resolveSandbox({ runtime: { image: "node:24", kind: "container", networkPolicy: { allow: ["*"] } } }, {});
    expect(open.plan.executionAuthority.network).toBe("unrestricted");
  });

  it("rejects invalid options before a session opens", async () => {
    const cases: [ContainerSandboxOptions, RegExp][] = [
      [{ image: "" }, /image must be a non-empty string/],
      [{ credentials: { GH_TOKEN: { hosts: ["api.github.com"], value: "x" } }, image: "node:24", networkPolicy: "deny-all" }, /credentials need a network/],
      [{ credentials: { PATH: { hosts: ["api.github.com"], value: "x" } }, image: "node:24" }, /PATH is managed/],
      [{ credentials: { GH_TOKEN: { hosts: [], value: "x" } }, image: "node:24" }, /requires at least one host/],
      [{ image: "node:24", networkPolicy: { allow: ["https://example.com"] } }, /networkPolicy host must be a host name/],
      [{ image: "node:24", networkPolicy: { allow: ["example.com:99999"] } }, /networkPolicy host must be a host name/],
      [{ cpu: 0, image: "node:24" }, /cpu must be a positive number/],
      [{ image: "node:24", memory: 1 }, /memory must be a whole number of MiB/],
    ];
    for (const [options, message] of cases) {
      await expect(resolveSandbox({ runtime: { kind: "container", ...options } }, {})).rejects.toThrow(message);
    }
  });

  it("rejects a credential that is also declared in sandbox.env", async () => {
    await expect(resolveSandbox({
      env: { GH_TOKEN: "visible" },
      runtime: { credentials: { GH_TOKEN: { hosts: ["api.github.com"], value: "x" } }, image: "node:24", kind: "container" },
    }, {})).rejects.toThrow(/also declared in sandbox.env/);
  });

  it.each(["26.1.5", "27.5.1", "unknown"])("rejects daemon %s before creating a network", async (serverVersion) => {
    const fake = await fakeDocker({ serverVersion });
    const sandbox = await resolveSandbox({ runtime: { docker: fake.docker, image: "node:24", kind: "container" } }, {});
    await expect(sandbox.open()).rejects.toThrow(/requires Docker Engine 28 or newer/);
    expect((await fake.calls()).map(call => call.argv[0])).toEqual(["version"]);
  });

  it.each([
    { KernelVersion: "6.10.14-linuxkit", OSType: "linux", OperatingSystem: "Docker Desktop", SecurityOptions: [] },
    { KernelVersion: "6.14.8-orbstack", OSType: "linux", OperatingSystem: "OrbStack", SecurityOptions: [] },
    { KernelVersion: "4.4.0-19041-Microsoft", OSType: "linux", OperatingSystem: "Ubuntu 20.04", SecurityOptions: [] },
    { KernelVersion: "5.15.167.4-microsoft-standard-WSL2", OSType: "linux", OperatingSystem: "Ubuntu 24.04", SecurityOptions: [] },
    { KernelVersion: "6.8.0-generic", OSType: "linux", OperatingSystem: "Ubuntu 24.04", SecurityOptions: ["name=rootless"] },
    { KernelVersion: "10.0", OSType: "windows", OperatingSystem: "Windows Server", SecurityOptions: [] },
    {},
  ])("rejects an isolated networkPolicy on unsupported daemon $OperatingSystem before creating resources", async (serverInfo) => {
    for (const networkPolicy of ["deny-all", { allow: ["*"] }, { allow: ["registry.npmjs.org"] }] as const) {
      const fake = await fakeDocker({ serverInfo });
      const sandbox = await resolveSandbox({ runtime: { docker: fake.docker, image: "node:24", kind: "container", networkPolicy } }, {});
      await expect(sandbox.open()).rejects.toThrow(/requires rootful Docker Engine on native Linux/);
      expect((await fake.calls()).map(call => call.argv[0])).toEqual(["version", "info"]);
    }
  });

  it.each([
    { KernelVersion: "6.10.14-linuxkit", OSType: "linux", OperatingSystem: "Docker Desktop", SecurityOptions: [] },
    { KernelVersion: "6.8.0-generic", OSType: "linux", OperatingSystem: "Ubuntu 24.04", SecurityOptions: ["name=rootless"] },
  ])("runs with networkPolicy allow-all on daemon $OperatingSystem", async (serverInfo) => {
    const fake = await fakeDocker({ serverInfo });
    const sandbox = await resolveSandbox({ runtime: { docker: fake.docker, image: "node:24", kind: "container", networkPolicy: "allow-all" } }, {});
    expect(sandbox.plan.executionAuthority).toMatchObject({ isolation: "container", network: "unrestricted" });
    const session = await sandbox.open();
    onTestFinished(() => session.close());
    expect((await session.exec("true")).ok).toBe(true);
    await session.close();
    expect((await fake.calls()).map(call => call.argv[0])).not.toContain("info");
  });

  it("names the fix when the Docker CLI is missing", async () => {
    const root = await tempRoot("vitehub-container-");
    const sandbox = await resolveSandbox({ runtime: { docker: join(root, "docker"), image: "node:24", kind: "container", networkPolicy: { allow: ["*"] } } }, {});
    await expect(sandbox.open()).rejects.toMatchObject({
      code: "SANDBOX_DOCKER_UNAVAILABLE",
      fix: expect.stringContaining("/var/run/docker.sock"),
      message: expect.stringContaining("not installed or not on PATH"),
    });
  });

  it("names the fix when the Docker daemon is not reachable", async () => {
    const root = await tempRoot("vitehub-container-");
    const docker = await writeExecutable(root, "docker", "echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' >&2\nexit 1");
    const sandbox = await resolveSandbox({ runtime: { docker, image: "node:24", kind: "container", networkPolicy: { allow: ["*"] } } }, {});
    await expect(sandbox.open()).rejects.toMatchObject({
      code: "SANDBOX_DOCKER_UNAVAILABLE",
      fix: expect.stringContaining("DOCKER_HOST"),
      message: expect.stringContaining("Cannot connect to the Docker daemon"),
    });
  });

  it.each(["deny-all", { allow: ["*"] }] as const)("accepts native Azure Linux with networkPolicy %j", async (networkPolicy) => {
    const fake = await fakeDocker({
      serverInfo: {
        KernelVersion: "6.6.112.1-1.azl3",
        OSType: "linux",
        OperatingSystem: "Microsoft Azure Linux 3.0",
        SecurityOptions: ["name=seccomp,profile=builtin", "name=cgroupns"],
      },
    });
    const session = await openContainer({ docker: fake.docker, image: "node:24", networkPolicy });
    expect((await session.exec("true")).ok).toBe(true);
  });

  it("gives networkPolicy allow-all a bridge network with no broker and no proxy", async () => {
    const fake = await fakeDocker({ serverInfo: { KernelVersion: "6.10.14-linuxkit", OSType: "linux", OperatingSystem: "Docker Desktop", SecurityOptions: [] } });
    const sandbox = await resolveSandbox({ runtime: { docker: fake.docker, image: "node:24", kind: "container", networkPolicy: "allow-all" } }, {});
    expect(sandbox.plan.executionAuthority).toMatchObject({ isolation: "container", network: "unrestricted" });
    const session = await sandbox.open();
    await session.exec("true");
    await session.close();
    const calls = await fake.calls();
    const network = calls.find(call => call.argv[0] === "network" && call.argv[1] === "create");
    expect(network?.argv).not.toContain("--internal");
    expect(network?.argv.join(" ")).not.toContain("gateway_mode");
    expect(calls.some(call => call.argv.includes("mitmproxy/mitmproxy:12.2.3"))).toBe(false);
    const command = calls.find(call => call.argv[0] === "exec" && call.argv.includes("true"));
    expect(command?.argv.join(" ")).not.toMatch(/PROXY/);
  });

  it("removes the containers and networks of dead processes before the first session", async () => {
    const host = hostname();
    const dead = spawnSync(process.execPath, ["-e", "require('node:fs').writeSync(1, String(process.pid))"], { encoding: "utf8" }).stdout;
    const fake = await fakeDocker({
      networks: `vitehub-sandbox-a-net\t${host}:${dead}:1\nvitehub-sandbox-b-net\t${host}:${process.ppid}:1\nvitehub-sandbox-c-net\tother-host:${dead}:1\n`,
      ps: `vitehub-sandbox-a\t${host}:${dead}:1\nvitehub-sandbox-a-broker\t${host}:${dead}:1\nvitehub-sandbox-b\t${host}:${process.ppid}:1\n`,
    });
    const sandbox = await resolveSandbox({ runtime: { docker: fake.docker, image: "node:24", kind: "container" } }, {});
    for (let index = 0; index < 2; index++) {
      const session = await sandbox.open();
      await session.close();
    }
    const calls = (await fake.calls()).map(call => call.argv);
    expect(calls.filter(argv => argv[0] === "ps")).toHaveLength(1);
    expect(calls.filter(argv => argv[0] === "version")).toHaveLength(2);
    expect(calls.filter(argv => argv[0] === "info")).toHaveLength(2);
    expect(calls).toContainEqual(["rm", "-f", "vitehub-sandbox-a", "vitehub-sandbox-a-broker"]);
    expect(calls).toContainEqual(["network", "rm", "vitehub-sandbox-a-net"]);
    const run = calls.find(argv => argv[0] === "run" && argv.includes("node:24"))!;
    expect(run).toEqual(expect.arrayContaining(["--label", `dev.vitehub.sandbox.owner=${host}:${process.pid}:${Math.round(performance.timeOrigin)}`]));
  });

  it("rejects a switch to Docker Desktop between isolated sessions", async () => {
    const root = await tempRoot("vitehub-container-context-");
    const selectDaemon = (os: string) => writeExecutable(root, "docker", `case "$1" in
  version) echo 29.1.3 ;;
  info) echo '{"KernelVersion":"6.8","OSType":"linux","OperatingSystem":"${os}","SecurityOptions":[]}' ;;
esac`);
    const docker = await selectDaemon("Ubuntu");
    const sandbox = await resolveSandbox({ runtime: { docker, image: "node:24", kind: "container", networkPolicy: "deny-all" } }, {});
    const first = await sandbox.open();
    await first.close();
    await selectDaemon("Docker Desktop");
    await expect(sandbox.open()).rejects.toThrow(/requires rootful Docker Engine on native Linux/);
  });

  it("probes Docker on each explicit readiness check", async () => {
    const fake = await fakeDocker();
    const runtime = createContainerRuntime({ docker: fake.docker, image: "node:24", networkPolicy: "allow-all" });
    await runtime.check();
    await runtime.check();
    expect((await fake.calls()).filter(call => call.argv[0] === "version")).toHaveLength(2);
  });

  it("evicts the cached daemon check after a daemon error", async () => {
    const root = await tempRoot("vitehub-container-evict-");
    const log = join(root, "calls.jsonl");
    const state = join(root, "fail-next");
    const docker = await writeExecutable(root, "docker", `#!/usr/bin/env node
const { appendFileSync, existsSync, unlinkSync, writeSync } = require("node:fs")
const argv = process.argv.slice(2)
appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n")
if (argv[0] === "version") { writeSync(1, "29.1.3"); process.exit(0) }
if (argv[0] === "network" && argv[1] === "create" && existsSync(${JSON.stringify(state)})) {
  unlinkSync(${JSON.stringify(state)})
  writeSync(2, "daemon restarted")
  process.exit(1)
}
process.exit(0)
`);
    const sandbox = await resolveSandbox({ runtime: { docker, networkPolicy: "allow-all", image: "node:24", kind: "container" } }, {});
    const first = await sandbox.open();
    await first.close();
    const second = await sandbox.open();
    await second.close();

    const { writeFileSync } = await import("node:fs");
    writeFileSync(state, "1");
    await expect(sandbox.open()).rejects.toThrow(/daemon restarted/);

    const third = await sandbox.open();
    await third.close();

    const calls = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line) as string[]);
    expect(calls.filter(argv => argv[0] === "version")).toHaveLength(2);
    expect(calls.filter(argv => argv[0] === "info")).toHaveLength(0);
  });

  it("keeps credential values off the Docker command line and out of the Sandbox", async () => {
    const fake = await fakeDocker();
    const secret = "ghp_real_secret_value";
    const sandbox = await resolveSandbox({
      env: { PROJECT_ENV: "test" },
      runtime: {
        credentials: { GH_TOKEN: { hosts: ["api.github.com"], value: async () => secret } },
        docker: fake.docker,
        image: "node:24",
        kind: "container",
        networkPolicy: { allow: ["registry.npmjs.org"] },
      },
    }, {});
    const session = await sandbox.open();
    await session.exec("true");
    await session.close();

    const calls = await fake.calls();
    for (const call of calls) expect(call.argv.join(" ")).not.toContain(secret);

    const brokerRun = calls.find(call => call.argv[0] === "run" && call.argv.includes("mitmproxy/mitmproxy:12.2.3"));
    expect(brokerRun?.env.VITEHUB_BROKER_SECRET_0).toBe(secret);
    expect(brokerRun?.argv).toEqual(expect.arrayContaining(["--network", "bridge", "-e", "VITEHUB_BROKER_SECRET_0"]));

    const sandboxRun = calls.find(call => call.argv[0] === "run" && call.argv.includes("node:24"));
    expect(sandboxRun?.argv).toEqual(expect.arrayContaining(["--init", "--security-opt", "no-new-privileges:true", "--cap-drop", "NET_RAW"]));
    expect(sandboxRun?.argv[sandboxRun.argv.indexOf("--network") + 1]).toMatch(/-net$/);
    const network = calls.find(call => call.argv[0] === "network" && call.argv[1] === "create");
    expect(network?.argv).toEqual(expect.arrayContaining([
      "--internal", "com.docker.network.bridge.gateway_mode_ipv4=isolated", "com.docker.network.bridge.gateway_mode_ipv6=isolated",
    ]));

    const command = calls.find(call => call.argv[0] === "exec" && call.argv.includes("true"));
    expect(command?.argv).toEqual(expect.arrayContaining(["-e", "GH_TOKEN", "-e", "PROJECT_ENV"]));
    expect(command?.env.GH_TOKEN).toMatch(/^vitehub-GH_TOKEN-[0-9a-f]{32}$/);
    expect(command?.env.PROJECT_ENV).toBe("test");
    expect(command?.argv).toEqual(expect.arrayContaining(["-e", "HOME=/vitehub/home", "-e", "HTTPS_PROXY", "-e", "NODE_EXTRA_CA_CERTS"]));

    const removal = calls.find(call => call.argv[0] === "rm" && call.argv[1] === "-f");
    expect(removal?.argv).toHaveLength(4);
    expect(calls.at(-1)?.argv.slice(0, 2)).toEqual(["network", "rm"]);
  });

  it.each(["kill", "abort"])("waits for PID registration on immediate %s", async (action) => {
    const fake = await fakeDocker({ processes: true });
    const session = await openContainer({ docker: fake.docker, image: "node:24" });
    const controller = new AbortController();
    const child = await session.spawn!("sh", ["-c", "sleep 1; true"], { signal: controller.signal });
    if (action === "kill") {
      await child.kill();
      expect((await child.wait()).code).not.toBe(0);
    } else {
      const reason = new Error("cancel spawn");
      controller.abort(reason);
      await expect(child.wait()).rejects.toBe(reason);
    }
    const calls = await fake.calls();
    expect(calls.filter(call => call.argv[0] === "signal-result").at(-1)?.argv[1]).toBe("0");
  });

  it("waits for registration when exec is aborted immediately", async () => {
    const fake = await fakeDocker({ processes: true });
    const session = await openContainer({ docker: fake.docker, image: "node:24" });
    const controller = new AbortController();
    const result = session.exec("sh", ["-c", "sleep 1; true"], { signal: controller.signal });
    controller.abort(new Error("cancel exec"));
    await expect(result).rejects.toThrow("cancel exec");
    expect((await fake.calls()).filter(call => call.argv[0] === "signal-result").at(-1)?.argv[1]).toBe("0");
  });

  it.each(["kill", "abort"])("reports a failed signal command on %s", async (action) => {
    const fake = await fakeDocker({ processes: true, failSignals: true });
    const session = await openContainer({ docker: fake.docker, image: "node:24" });
    const controller = new AbortController();
    const child = await session.spawn!("sh", ["-c", "sleep 1; true"], { signal: controller.signal });
    if (action === "kill") {
      await expect(child.kill()).rejects.toThrow(/signal exec failed/);
      await child.wait();
    } else {
      controller.abort();
      await expect(child.wait()).rejects.toThrow(/signal exec failed/);
    }
  });
});

const dockerTests = process.env.VITEHUB_SANDBOX_DOCKER_TEST === "1";

describe.skipIf(!dockerTests)("container Sandbox runtime with Docker", () => {
  const image = process.env.VITEHUB_SANDBOX_DOCKER_IMAGE || "node:24-bookworm";

  it.each(["deny-all", { allow: ["*"] }] as const)("blocks direct host services with networkPolicy %j", { timeout: 120_000 }, async (networkPolicy) => {
    const server = createServer(socket => socket.end("host-service"));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "0.0.0.0", resolve);
    });
    onTestFinished(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing host listener address");
    const session = await openContainer({ image, networkPolicy });
    const container = execFileSync("docker", ["ps", "--filter", "label=dev.vitehub.sandbox", "--format", "{{.Names}}"], { encoding: "utf8" })
      .trim().split("\n").find(name => !name.endsWith("-broker"))!;
    const network = execFileSync("docker", ["inspect", container, "--format", "{{range .NetworkSettings.Networks}}{{.NetworkID}}{{end}}"], { encoding: "utf8" }).trim();
    const subnet = execFileSync("docker", ["network", "inspect", network, "--format", "{{(index .IPAM.Config 0).Subnet}}"], { encoding: "utf8" }).trim();
    const gateway = subnet.split("/")[0]!.replace(/\.\d+$/, ".1");
    const defaultGateway = execFileSync("docker", ["network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"], { encoding: "utf8" }).trim();
    for (const host of new Set([gateway, defaultGateway, "host.docker.internal"])) {
      const result = await session.exec("node", ["-e", `
        const socket = require('node:net').connect(${address.port}, ${JSON.stringify(host)});
        socket.on('connect', () => process.exit(1));
        socket.on('error', () => process.exit(0));
        socket.setTimeout(2000, () => process.exit(0));
      `]);
      expect(result.code).toBe(0);
    }
  });

  it("lets networkPolicy allow-all open raw TCP connections", { timeout: 120_000 }, async () => {
    const session = await openContainer({ image, networkPolicy: "allow-all" });
    const result = await session.exec("node", ["-e", `
      const socket = require('node:net').connect(53, '1.1.1.1');
      socket.on('connect', () => { process.stdout.write('connected'); socket.destroy() });
      socket.on('error', error => { console.error(error.message); process.exit(1) });
      socket.setTimeout(5000, () => process.exit(2));
    `]);
    expect(result.stdout).toBe("connected");
    expect((await session.exec("sh", ["-c", "env | grep -ci proxy || true"])).stdout.trim()).toBe("0");
  });

  it("has no network exit with networkPolicy deny-all", { timeout: 120_000 }, async () => {
    const session = await openContainer({ image, networkPolicy: "deny-all" });
    const result = await session.exec("sh", ["-c", "curl -sS -m 5 https://example.com -o /dev/null"]);
    expect(result.ok).toBe(false);
    await session.fs.writeFile("input.bin", new Uint8Array([0, 1, 255]));
    expect(await session.fs.readFile("input.bin")).toEqual(new Uint8Array([0, 1, 255]));
    expect(await session.fs.readFile("missing.bin")).toBeNull();
  });

  it("allows an HTTPS IP address without a server name", { timeout: 120_000 }, async () => {
    const session = await openContainer({ image, networkPolicy: { allow: ["1.1.1.1"] } });
    const result = await session.exec("sh", ["-c", "curl -sS -o /dev/null -w '%{http_code}' https://1.1.1.1/"]);
    expect(result.stdout).not.toBe("403");
    expect(result.stdout).toMatch(/^[23]\d\d$/);
  });

  it("brokers the networkPolicy and credentials", { timeout: 180_000 }, async () => {
    const session = await openContainer({
      credentials: { NPM_TOKEN: { hosts: ["registry.npmjs.org"], value: "real-value" } },
      image,
      networkPolicy: { allow: ["registry.npmjs.org"] },
    });
    const placeholder = await session.exec("sh", ["-c", "printf %s \"$NPM_TOKEN\""]);
    expect(placeholder.stdout).toMatch(/^vitehub-NPM_TOKEN-[0-9a-f]{32}$/);

    const allowed = await session.exec("sh", ["-c", "curl -sS -o /dev/null -w '%{http_code}' https://registry.npmjs.org/vite-hub"]);
    expect(allowed.stdout).toBe("200");

    const denied = await session.exec("sh", ["-c", "curl -sS -o /dev/null -w '%{http_code}' https://example.com; true"]);
    expect(`${denied.stdout}${denied.stderr}`).toContain("403");

    const ssh = await session.exec("sh", ["-c", "curl -sS -m 5 --proxytunnel https://registry.npmjs.org:22; true"]);
    expect(`${ssh.stdout}${ssh.stderr}`).toContain("403");

    const host = await session.exec("sh", ["-c", "curl -sS -o /dev/null -w '%{http_code}' -H 'Host: example.com' -H \"Authorization: Bearer $NPM_TOKEN\" https://registry.npmjs.org/vite-hub"]);
    expect(host.stdout).toBe("403");
    const sni = await session.exec("sh", ["-c", "printf 'GET / HTTP/1.1\\r\\nHost: registry.npmjs.org\\r\\nConnection: close\\r\\n\\r\\n' | openssl s_client -quiet -proxy vitehub-broker:8080 -connect registry.npmjs.org:443 -servername example.com -CAfile /vitehub/broker-ca.pem 2>/dev/null | head -1"]);
    expect(sni.stdout).toContain("403");

    const fetched = await session.exec("node", ["-e", "fetch('https://registry.npmjs.org/vite-hub').then(r => console.log(r.status))"]);
    expect(fetched.stdout.trim()).toBe("200");

    const broker = execFileSync("docker", ["ps", "--filter", "label=dev.vitehub.sandbox", "--filter", "name=-broker", "--format", "{{.Names}}"], { encoding: "utf8" }).trim().split("\n")[0]!;
    await session.exec("sh", ["-c", "curl -sS -o /dev/null -H \"Authorization: Bearer $NPM_TOKEN\" https://registry.npmjs.org/vite-hub"]);
    expect(execFileSync("docker", ["logs", broker], { encoding: "utf8" })).toContain("\"injected\": [\"NPM_TOKEN\"]");

    const child = await session.spawn!("cat", [], { stdin: true });
    const writer = child.stdin!.getWriter();
    await writer.write(new TextEncoder().encode("ping"));
    await writer.close();
    expect(await new Response(child.stdout).text()).toBe("ping");
    expect((await child.wait()).code).toBe(0);

    const sleeper = await session.spawn!("sh", ["-c", "sleep 301; true"]);
    await sleeper.kill();
    expect((await sleeper.wait()).code).not.toBe(0);
    expect((await session.exec("sh", ["-c", "ps -eo args | grep -c '[s]leep 301' || true"])).stdout.trim()).toBe("0");

    const controller = new AbortController();
    const aborted = await session.spawn!("sh", ["-c", "sleep 302; true"], { signal: controller.signal });
    controller.abort();
    expect((await aborted.wait()).code).not.toBe(0);
    expect((await session.exec("sh", ["-c", "ps -eo args | grep -c '[s]leep 302' || true"])).stdout.trim()).toBe("0");
    await session.close();
    expect(execFileSync("docker", ["ps", "-aq", "--filter", "label=dev.vitehub.sandbox"], { encoding: "utf8" }).trim()).toBe("");
    expect(execFileSync("docker", ["network", "ls", "-q", "--filter", "label=dev.vitehub.sandbox"], { encoding: "utf8" }).trim()).toBe("");
  });
});
