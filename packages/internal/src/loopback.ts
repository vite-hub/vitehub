/**
 * Whether a URL `hostname` is `localhost`, an address in `127.0.0.0/8`, or `[::1]`. It refuses `*.localhost`, because
 * some systems ask a DNS server for those names, so plain `http` to them can leave this machine.
 */
export function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname)
}

/** Whether a URL `hostname` is a loopback host as browsers define it: {@link isLoopbackHostname}, or a `*.localhost` name. */
export function isLocalHostname(hostname: string): boolean {
  return isLoopbackHostname(hostname) || hostname.endsWith(".localhost")
}
