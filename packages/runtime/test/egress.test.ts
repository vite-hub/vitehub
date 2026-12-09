import { describe, expect, it } from "vitest"

import { isIpAddress, privateAddressRange, privateDestination } from "../src/internal/egress.ts"

describe("privateAddressRange()", () => {
  it.each([
    ["0.0.0.0", "unspecified"],
    ["10.1.2.3", "private"],
    ["100.64.0.1", "shared (CGNAT)"],
    ["100.127.255.255", "shared (CGNAT)"],
    ["127.0.0.1", "loopback"],
    ["127.255.0.9", "loopback"],
    ["169.254.169.254", "link-local"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.168.1.1", "private"],
    ["192.0.2.10", "reserved"],
    ["198.18.0.1", "reserved"],
    ["224.0.0.1", "multicast"],
    ["255.255.255.255", "reserved"],
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["[::1]", "loopback"],
    ["0:0:0:0:0:0:0:1", "loopback"],
    ["fc00::1", "unique local"],
    ["fd12:3456::1", "unique local"],
    ["fe80::1", "link-local"],
    ["fe80::1%eth0", "link-local"],
    ["ff02::1", "multicast"],
    ["::ffff:127.0.0.1", "loopback"],
    ["::ffff:7f00:1", "loopback"],
    ["::ffff:a9fe:a9fe", "link-local"],
    ["::ffff:10.0.0.1", "private"],
    ["64:ff9b::a9fe:a9fe", "link-local"],
    ["2002:a9fe:a9fe::1", "link-local"],
    ["::7f00:1", "reserved"],
    ["2001:db8::1", "reserved"],
    ["100::1", "reserved"],
  ])("blocks %s as %s", (address, range) => {
    expect(privateAddressRange(address)).toBe(range)
  })

  it.each(["1.1.1.1", "8.8.8.8", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", "2606:4700:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808"])("allows the public address %s", (address) => {
    expect(privateAddressRange(address)).toBeUndefined()
  })

  it.each(["example.com", "1.2.3", "256.1.1.1", "1::2::3", "12345::1"])("reads %s as no address", (text) => {
    expect(privateAddressRange(text)).toBeUndefined()
    expect(isIpAddress(text)).toBe(false)
  })
})

describe("privateDestination()", () => {
  it.each([
    ["http://2130706433/", "loopback"],
    ["http://0177.0.0.1/", "loopback"],
    ["http://0x7f000001/", "loopback"],
    ["http://0x7f.1/", "loopback"],
    ["http://127.1/", "loopback"],
    ["http://0251.0376.0251.0376/latest/meta-data/", "link-local"],
    ["http://[::ffff:127.0.0.1]/", "loopback"],
    ["http://[::ffff:169.254.169.254]/", "link-local"],
    ["http://[fd00::1]:8080/", "unique local"],
  ])("blocks %s, which the URL parser normalizes to a %s address", (url, range) => {
    expect(privateDestination(new URL(url))).toContain(`a ${range} address`)
  })

  it.each(["http://localhost/", "http://LOCALHOST./", "http://app.localhost:3000/", "http://printer.local/", "http://metadata.google.internal/", "http://router.home.arpa/"])("blocks the local name in %s", (url) => {
    expect(privateDestination(new URL(url))).toContain("is a local name")
  })

  it.each(["file:///etc/passwd", "ftp://example.com/", "gopher://example.com/", "data:text/plain,hi", "javascript:alert(1)"])("blocks the scheme of %s", (url) => {
    expect(privateDestination(new URL(url))).toMatch(/^the scheme .+ is not http: or https:$/)
  })

  it.each(["https://example.com/", "http://example.com:8080/path", "https://1.1.1.1/", "https://[2606:4700:4700::1111]/", "https://localhost.example.com/"])("allows %s", (url) => {
    expect(privateDestination(new URL(url))).toBeUndefined()
  })
})
