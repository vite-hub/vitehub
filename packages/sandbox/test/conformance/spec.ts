import { randomUUID } from "node:crypto"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { defineCapabilityConformance, expectDocsMatrix } from "../../../internal/test-utils/conformance.ts"
import { useSandbox } from "../../src/index.ts"

import type { SandboxHandle, SandboxSettings } from "../../src/index.ts"
import type { SandboxConformanceHost } from "./host.ts"

const TEST_TIMEOUT = 30_000
const secret = "conformance-secret-value"
const credentials = { VITEHUB_TOKEN: { hosts: ["api.example.com"], value: secret } }
const hostsPage = new URL("../../../../docs/content/docs/sandbox/hosts.md", import.meta.url)

export function defineSandboxConformance(host: SandboxConformanceHost): void {
  type OpenOptions = SandboxSettings & { snapshot?: string }

  function open(settings: OpenOptions = {}, id?: string): SandboxHandle {
    return useSandbox(id, { ...host.options?.(), ...settings, driver: host.driver() })
  }

  async function within<T>(run: (sandbox: SandboxHandle) => Promise<T>, settings?: OpenOptions): Promise<T> {
    const sandbox = open(settings)
    try {
      return await run(sandbox)
    }
    finally {
      await sandbox.close()
    }
  }

  describe(`sandbox conformance: ${host.name}`, { timeout: TEST_TIMEOUT }, () => {
    beforeAll(async () => {
      await host.setup()
    }, TEST_TIMEOUT)
    afterAll(async () => {
      await host.teardown()
    })

    it("uses the driver and the capabilities of the driver subpath", () => {
      const sandbox = open()
      expect(sandbox.driver).toBe(host.name)
      expect(sandbox.capabilities).toBe(host.capabilities)
    })

    it("matches its column of the capability table in the hosts page", async () => {
      await expectDocsMatrix(hostsPage, { [host.column]: host.capabilities })
    })

    defineCapabilityConformance({
      primitive: "SANDBOX",
      capabilities: host.capabilities,
      facts: ["homeState", "hostCwd", "resume"],
      operations: {
        resources: async () => await within(async sandbox => await sandbox.exec("true"), { cpu: 1, memory: 2048 }),
        networkPolicy: async () => await within(async sandbox => await sandbox.exec("true"), { networkPolicy: "allow-all" }),
        credentials: async () => await within(async sandbox => await sandbox.exec("true"), { credentials }),
        execStdin: async () => await within(async sandbox => await sandbox.exec("cat", [], { stdin: "input" })),
        ports: async () => await within(async sandbox => await sandbox.expose(host.port)),
        rename: async () => await within(async (sandbox) => {
          await sandbox.fs.writeFile("from.txt", "moved")
          return await sandbox.fs.rename("from.txt", "to.txt")
        }),
        fetch: async () => await within(async sandbox => await sandbox.fetch(host.port, new Request("http://sandbox.test/"))),
        status: async () => await within(async sandbox => await sandbox.status()),
        extend: async () => await within(async sandbox => await sandbox.extend("1m")),
        networkPolicyUpdate: async () => await within(async sandbox => await sandbox.setNetworkPolicy("allow-all")),
        pty: async () => await within(async sandbox => await sandbox.spawn("sh", ["-c", "true"], { pty: true })),
        snapshot: async () => await within(async sandbox => await sandbox.snapshot()),
        spawn: async () => await within(async (sandbox) => {
          const [error, process] = await sandbox.spawn("sh", ["-c", "printf spawned"])
          await process?.wait()
          return [error, process]
        }),
      },
    })

    it.runIf(host.capabilities.resources)("opens with cpu and memory", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("true")
        expect(error).toBeUndefined()
        expect(result?.exitCode).toBe(0)
      }, { cpu: 1, memory: 2048 })
    })

    it.runIf(host.capabilities.networkPolicy)("opens with each form of networkPolicy", async () => {
      for (const networkPolicy of ["allow-all", "deny-all", { allow: ["api.example.com"] }] as const) {
        await within(async (sandbox) => {
          const [error, plan] = await sandbox.plan()
          expect(error).toBeUndefined()
          expect(plan?.executionAuthority.network).toBe(networkPolicy === "allow-all" ? "unrestricted" : networkPolicy === "deny-all" ? "none" : "restricted")
        }, { networkPolicy })
      }
    })

    it.runIf(host.capabilities.credentials)("adds the credential to requests to its host, and the Sandbox env holds a placeholder", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("sh", ["-c", "printf %s \"$VITEHUB_TOKEN\""])
        expect(error).toBeUndefined()
        const placeholder = result?.stdout ?? ""
        expect(placeholder).toMatch(/^vitehub-VITEHUB_TOKEN-[0-9a-f]{32}$/)
        const [, env] = await sandbox.exec("env")
        expect(env?.stdout).not.toContain(secret)
        if (!host.credentialRequest) throw new Error(`The ${host.name} conformance host has no credentialRequest()`)
        expect(await host.credentialRequest("api.example.com", { authorization: `Bearer ${placeholder}` })).toMatchObject({ authorization: `Bearer ${secret}` })
        expect(await host.credentialRequest("other.example.com", { authorization: `Bearer ${placeholder}` })).toMatchObject({ authorization: `Bearer ${placeholder}` })
      }, { credentials, networkPolicy: "allow-all" })
    })

    it("returns the exit code and the output of a command", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("sh", ["-c", "printf out; printf err >&2; exit 3"])
        expect(error).toBeUndefined()
        expect(result).toEqual({ exitCode: 3, stderr: "err", stdout: "out" })
      })
    })

    it("gives the command its env", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("sh", ["-c", "printf %s \"$GREETING\""], { env: { GREETING: "hello" } })
        expect(error).toBeUndefined()
        expect(result?.stdout).toBe("hello")
      })
    })

    it.runIf(host.capabilities.execStdin)("gives the command its stdin", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("cat", [], { stdin: new Uint8Array([105, 110]) })
        expect(error).toBeUndefined()
        expect(result?.stdout).toBe("in")
      })
    })

    it("writes text and bytes and reads them back", async () => {
      await within(async (sandbox) => {
        const bytes = new Uint8Array([0, 1, 127, 128, 255])
        expect(await sandbox.fs.writeFile("nested/text.txt", "text", { recursive: true })).toEqual([undefined, undefined])
        expect(await sandbox.fs.appendFile("nested/text.txt", " more")).toEqual([undefined, undefined])
        expect(await sandbox.fs.writeFile("bytes.bin", bytes)).toEqual([undefined, undefined])
        expect(await sandbox.fs.readFile("nested/text.txt")).toEqual([undefined, "text more"])
        expect(await sandbox.fs.readFile("bytes.bin", { encoding: "binary" })).toEqual([undefined, bytes])
        expect(await sandbox.fs.copyFile("bytes.bin", "copy.bin")).toEqual([undefined, undefined])
        expect(await sandbox.fs.readFile("copy.bin", { encoding: "binary" })).toEqual([undefined, bytes])
      })
    })

    it.runIf(host.capabilities.spawn)("writes and reads a stream of bytes in chunks", async () => {
      await within(async (sandbox) => {
        const chunk = Uint8Array.from({ length: 64 * 1024 + 1 }, (_, index) => index % 251)
        const chunks = 64
        let sent = 0
        const source = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent++ === chunks) return controller.close()
            controller.enqueue(chunk)
          },
        })
        expect(await sandbox.fs.writeFile("streams/big.bin", source, { recursive: true })).toEqual([undefined, undefined])
        expect(await sandbox.fs.stat("streams/big.bin")).toEqual([undefined, { path: "streams/big.bin", size: chunk.length * chunks, type: "file" }])
        const [error, stream] = await sandbox.fs.readFile("streams/big.bin", { encoding: "stream" })
        expect(error).toBeUndefined()
        let size = 0
        let reads = 0
        let same = true
        for await (const part of stream!) {
          for (let index = 0; index < part.length; index++)
            same &&= part[index] === chunk[(size + index) % chunk.length]
          size += part.length
          reads++
        }
        expect({ reads: reads > 1, same, size }).toEqual({ reads: true, same: true, size: chunk.length * chunks })
        const [missing] = await sandbox.fs.readFile("streams/missing.bin", { encoding: "stream" })
        expect(missing?.code).toBe("SANDBOX_FILE_NOT_FOUND")
      })
    })

    it("lists, stats, and removes files", async () => {
      await within(async (sandbox) => {
        await sandbox.fs.writeFile("listed.txt", "four")
        expect(await sandbox.fs.stat("listed.txt")).toEqual([undefined, { path: "listed.txt", size: 4, type: "file" }])
        const [listError, entries] = await sandbox.fs.list(".")
        expect(listError).toBeUndefined()
        expect(entries?.map(entry => entry.name)).toContain("listed.txt")
        expect(await sandbox.fs.exists("listed.txt")).toEqual([undefined, true])
        expect(await sandbox.fs.rm("listed.txt")).toEqual([undefined, undefined])
        expect(await sandbox.fs.exists("listed.txt")).toEqual([undefined, false])
        const [error] = await sandbox.fs.readFile("listed.txt")
        expect(error?.code).toBe("SANDBOX_FILE_NOT_FOUND")
        const [statError] = await sandbox.fs.stat("listed.txt")
        expect(statError?.code).toBe("SANDBOX_FILE_NOT_FOUND")
      })
    })

    it("shares one folder between commands and files", async () => {
      await within(async (sandbox) => {
        await sandbox.exec("sh", ["-c", "printf made > made.txt"])
        expect(await sandbox.fs.readFile("made.txt")).toEqual([undefined, "made"])
        await sandbox.fs.writeFile("written.txt", "written")
        const [, result] = await sandbox.exec("cat", ["written.txt"])
        expect(result?.stdout).toBe("written")
      })
    })

    it.runIf(host.capabilities.spawn)("streams the output of a process", async () => {
      await within(async (sandbox) => {
        const [error, process] = await sandbox.spawn("sh", ["-c", "printf streamed"])
        expect(error).toBeUndefined()
        if (!process) throw new Error("spawn() returned no process")
        expect(await new Response(process.stdout).text()).toBe("streamed")
        expect(await process.wait()).toMatchObject({ code: 0 })
      })
    })

    it("reports pending, running and stopped", async () => {
      const sandbox = open()
      expect(await sandbox.status()).toEqual([undefined, { driver: host.name, id: undefined, state: "pending" }])
      await sandbox.exec("true")
      expect(await sandbox.status()).toEqual([undefined, { driver: host.name, id: undefined, state: "running" }])
      await sandbox.close()
      expect(await sandbox.status()).toEqual([undefined, { driver: host.name, id: undefined, state: "stopped" }])
    })

    it.runIf(host.capabilities.fetch)("sends a request to a port of the Sandbox", async () => {
      await within(async (sandbox) => {
        const local = host.name === "trusted-host"
        const script = `const server = require("node:http").createServer((request, response) => { if (request.url === "/redirect") return response.writeHead(302, { location: "/path" }).end(); let body = ""; request.on("data", chunk => { body += chunk }); request.on("end", () => response.end(request.method + " " + request.url + " " + body)) }).listen(${local ? 0 : host.port}, "127.0.0.1", () => console.log(server.address().port))`
        const [spawnError, server] = await sandbox.spawn("node", ["-e", script])
        expect(spawnError).toBeUndefined()
        if (!server) throw new Error("spawn() returned no server")
        try {
          let port = host.port
          if (local) {
            const reader = server.stdout.getReader()
            let line = ""
            try {
              while (!line.includes("\n")) {
                const { done, value } = await reader.read()
                if (done) throw new Error("The server stopped before it reported its port.")
                line += new TextDecoder().decode(value)
              }
              port = Number(line.trim())
            }
            finally {
              reader.releaseLock()
            }
          }
          let text = ""
          for (let attempt = 0; attempt < 50 && !text; attempt++) {
            const [error, response] = await sandbox.fetch(port, new Request("http://sandbox.test/path?query=1", { body: "sent", method: "POST" }))
            if (!error) text = await response!.text()
            else await new Promise(resolve => setTimeout(resolve, 200))
          }
          expect(text).toBe("POST /path?query=1 sent")
          const [redirectError, redirect] = await sandbox.fetch(port, new Request("http://sandbox.test/redirect"))
          expect(redirectError).toBeUndefined()
          expect(redirect?.status).toBe(302)
        }
        finally {
          await server.kill()
        }
      })
    })

    it.runIf(host.capabilities.extend)("extends the time of the Sandbox", async () => {
      await within(async (sandbox) => {
        const [error] = await sandbox.extend("-1s")
        expect(error?.code).toBe("SANDBOX_OPERATION_FAILED")
        expect((await sandbox.status())[1]?.state).toBe("pending")
        expect(await sandbox.extend("10m")).toEqual([undefined, undefined])
        expect(host.extended?.().at(-1)).toBe(600_000)
      })
    })

    it.runIf(host.capabilities.networkPolicyUpdate)("changes the network of the open Sandbox and keeps its credentials", async () => {
      await within(async (sandbox) => {
        expect(await sandbox.setNetworkPolicy({ allow: ["api.example.com"] })).toEqual([undefined, undefined])
        const [policy] = host.networkPolicies?.().slice(-1) ?? []
        expect(JSON.stringify(policy)).toContain("api.example.com")
        expect(JSON.stringify(policy)).toContain("authorization")
      }, { credentials, networkPolicy: "allow-all" })
    })

    it.runIf(host.capabilities.networkPolicyUpdate)("does not widen the new allowlist to keep credentials active", async () => {
      await within(async (sandbox) => {
        expect(await sandbox.setNetworkPolicy({ allow: ["other.example.com"] })).toEqual([undefined, undefined])
        expect(host.networkPolicies?.().at(-1)).toEqual({ allow: ["other.example.com"] })
        expect(await sandbox.setNetworkPolicy("deny-all")).toEqual([undefined, undefined])
        expect(host.networkPolicies?.().at(-1)).toBe("deny-all")
      }, { credentials, networkPolicy: "allow-all" })
    })

    it.runIf(host.capabilities.resume)("keeps a Sandbox with an id after close and resumes it", async () => {
      const id = `resume-${randomUUID()}`
      const first = open({}, id)
      expect(await first.fs.writeFile("kept.txt", "kept")).toEqual([undefined, undefined])
      await first.close()
      const second = open({}, id)
      expect(await second.fs.readFile("kept.txt")).toEqual([undefined, "kept"])
      expect(await second.destroy()).toEqual([undefined, undefined])
      const [closed] = await second.exec("true")
      expect(closed?.code).toBe("SANDBOX_CLOSED")
      const third = open({}, id)
      try {
        const [missing] = await third.fs.readFile("kept.txt")
        expect(missing?.code).toBe("SANDBOX_FILE_NOT_FOUND")
      }
      finally {
        await third.destroy()
      }
    })

    it.runIf(!host.capabilities.snapshot)("returns SANDBOX_OPERATION_UNSUPPORTED for the snapshot option", async () => {
      const sandbox = open({ snapshot: "snap_missing" })
      const [error] = await sandbox.exec("true")
      expect(error?.code).toBe("SANDBOX_OPERATION_UNSUPPORTED")
      expect(error?.data).toMatchObject({ operation: "snapshot" })
    })

    it.runIf(host.capabilities.snapshot)("starts a new Sandbox from a snapshot", async () => {
      const [saveError, saved] = await within(async (sandbox) => {
        await sandbox.fs.writeFile("saved.txt", "saved")
        return await sandbox.snapshot({ expiration: "1d" })
      })
      expect(saveError).toBeUndefined()
      expect(host.snapshotExpirations?.().at(-1)).toBe(86_400_000)
      await within(async (sandbox) => {
        expect(await sandbox.fs.readFile("saved.txt")).toEqual([undefined, "saved"])
      }, { snapshot: saved!.id })
    })

    it("closes once and returns SANDBOX_CLOSED after close", async () => {
      const sandbox = open()
      const [, ready] = await sandbox.exec("true")
      expect(ready?.exitCode).toBe(0)
      await sandbox.close()
      await sandbox.close()
      const [error] = await sandbox.exec("true")
      expect(error?.code).toBe("SANDBOX_CLOSED")
    })
  })
}
