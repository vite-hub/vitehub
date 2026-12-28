import { expect, it } from "vitest"

import { isLocalHostname, isLoopbackHostname } from "../src/loopback.ts"

it("accepts localhost and loopback addresses", () => {
  for (const url of ["http://localhost:3000", "http://LOCALHOST", "http://127.0.0.1", "http://127.1.2.3", "http://127.1", "http://[::1]:3000", "http://[0:0:0:0:0:0:0:1]"]) {
    const { hostname } = new URL(url)
    expect(isLoopbackHostname(hostname), url).toBe(true)
    expect(isLocalHostname(hostname), url).toBe(true)
  }
})

it("accepts *.localhost only as a local host name", () => {
  expect(isLoopbackHostname("app.localhost")).toBe(false)
  expect(isLocalHostname("app.localhost")).toBe(true)
})

it("refuses other hosts, including names that start or end like a loopback host", () => {
  for (const hostname of ["", "example.com", "localhost.example.com", "notlocalhost", "127.0.0.1.example.com", "1127.0.0.1", "0.0.0.0", "192.168.0.1", "[::]", "[::2]", "[::ffff:7f00:1]"]) {
    expect(isLoopbackHostname(hostname), hostname).toBe(false)
    expect(isLocalHostname(hostname), hostname).toBe(false)
  }
})
