const localNames = [/^localhost$/, /\.localhost$/, /\.local$/, /\.internal$/, /\.home\.arpa$/]

function parseIpv4(text: string): number[] | undefined {
  const parts = text.split(".")
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part))) return undefined
  const bytes = parts.map(Number)
  return bytes.every(byte => byte <= 255) ? bytes : undefined
}

function parseIpv6(text: string): number[] | undefined {
  let address = text.replace(/%.*$/, "")
  const dotted = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(address)
  if (dotted) {
    const bytes = parseIpv4(dotted[1]!)
    if (!bytes) return undefined
    address = `${address.slice(0, -dotted[1]!.length)}${((bytes[0]! << 8) | bytes[1]!).toString(16)}:${((bytes[2]! << 8) | bytes[3]!).toString(16)}`
  }
  const halves = address.split("::")
  if (halves.length > 2) return undefined
  const read = (half: string | undefined): string[] => half ? half.split(":") : []
  const head = read(halves[0])
  const tail = read(halves[1])
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined
  const groups = [...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"), ...tail]
  if (groups.some(group => !/^[\da-f]{1,4}$/i.test(group))) return undefined
  return groups.map(group => Number.parseInt(group, 16))
}

function ipv4Range([a = 0, b = 0, c = 0]: number[]): string | undefined {
  if (a === 0) return "unspecified"
  if (a === 127) return "loopback"
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private"
  if (a === 100 && b >= 64 && b <= 127) return "shared (CGNAT)"
  if (a === 169 && b === 254) return "link-local"
  if (a >= 224 && a <= 239) return "multicast"
  if (a >= 240) return "reserved"
  if ((a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 192 && b === 88 && c === 99) || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return "reserved"
  return undefined
}

function embeddedIpv4(high: number, low: number): number[] {
  return [high >> 8, high & 255, low >> 8, low & 255]
}

function ipv6Range(groups: number[]): string | undefined {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups
  const prefixZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  if (prefixZero && g5 === 0xFFFF) return ipv4Range(embeddedIpv4(g6, g7))
  if (g0 === 0x64 && g1 === 0xFF9B && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return ipv4Range(embeddedIpv4(g6, g7))
  if (g0 === 0x2002) return ipv4Range(embeddedIpv4(g1, g2))
  if (prefixZero && g5 === 0 && g6 === 0 && g7 === 0) return "unspecified"
  if (prefixZero && g5 === 0 && g6 === 0 && g7 === 1) return "loopback"
  if ((g0 & 0xFE00) === 0xFC00) return "unique local"
  if ((g0 & 0xFFC0) === 0xFE80) return "link-local"
  if ((g0 & 0xFFC0) === 0xFEC0) return "site-local"
  if ((g0 & 0xFF00) === 0xFF00) return "multicast"
  if ((g0 & 0xE000) !== 0x2000) return "reserved"
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0xDB8 || g1 === 2 || (g1 & 0xFFF0) === 0x10 || (g1 & 0xFFF0) === 0x20)) return "reserved"
  return undefined
}

/**
 * The range of an IP address that is not on the public internet, such as `"loopback"` or `"link-local"`, or
 * `undefined` for a public address or a text that is not an IP address. IPv6 addresses that embed an IPv4 address
 * (mapped, NAT64, 6to4) are judged by that IPv4 address. Only 2000::/3 is global unicast; inside it, Teredo, ORCHID,
 * benchmarking and documentation ranges are reserved too.
 */
export function privateAddressRange(address: string): string | undefined {
  const text = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address
  const v4 = parseIpv4(text)
  if (v4) return ipv4Range(v4)
  const v6 = text.includes(":") ? parseIpv6(text) : undefined
  return v6 ? ipv6Range(v6) : undefined
}

/** Whether a host is an IPv4 or IPv6 address literal, with or without the URL brackets. */
export function isIpAddress(host: string): boolean {
  const text = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host
  return parseIpv4(text) !== undefined || (text.includes(":") && parseIpv6(text) !== undefined)
}

/**
 * Why a URL must not be fetched for a user, or `undefined` when its scheme is `http:` or `https:` and its host is
 * neither a local name nor an IP address outside the public internet. This reads the URL only. A public name that
 * resolves to a private address passes; check each resolved address with `privateAddressRange()`.
 */
export function privateDestination(url: URL): string | undefined {
  if (url.protocol !== "http:" && url.protocol !== "https:") return `the scheme ${url.protocol} is not http: or https:`
  const host = url.hostname.toLowerCase().replace(/\.$/, "")
  if (!host) return "the URL has no host"
  if (localNames.some(pattern => pattern.test(host))) return `the host ${url.hostname} is a local name`
  const range = privateAddressRange(host)
  return range ? `the host ${url.hostname} is a ${range} address` : undefined
}
