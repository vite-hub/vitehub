const browsers: readonly (readonly [RegExp, string])[] = [
  [/Edg(?:e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
]

const systems: readonly (readonly [RegExp, string])[] = [
  [/iPhone|iPad/, "iOS"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
]

/** What a user agent tells: the names of the browser and the system, and the kind of device. */
export interface UserAgentInfo {
  browser: string | undefined
  os: string | undefined
  device: "desktop" | "mobile" | "tablet"
}

function androidTablet(line: string): boolean {
  const android = line.lastIndexOf("Android")
  return android !== -1 && !line.includes("Mobile", android)
}

export function parseUserAgent(userAgent: string): UserAgentInfo {
  const match = (list: readonly (readonly [RegExp, string])[]) => list.find(([pattern]) => pattern.test(userAgent))?.[1]
  const tablet = userAgent.includes("iPad") || (userAgent.includes("Android") && userAgent.split(/[\r\n\u2028\u2029]/).some(androidTablet))
  const device = tablet ? "tablet" : /Mobi|iPhone/.test(userAgent) ? "mobile" : "desktop"
  return { browser: match(browsers), os: match(systems), device }
}

const automated = /bot\b|bot[/;) ]|crawl|spider|slurp|headless|lighthouse|facebookexternalhit|preview|monitor|curl\/|wget\/|python|node|undici|go-http-client|java\//i

/** Whether a user agent names a crawler, a monitor, or an HTTP library, or is empty. */
export function isAutomatedUserAgent(userAgent: string): boolean {
  return userAgent === "" || automated.test(userAgent)
}

/** A short device label of a browser, such as `Chrome · macOS`, for lists of sessions. It never shows the user agent itself. */
export function userAgentDevice(userAgent: string): string {
  const { browser, os } = parseUserAgent(userAgent)
  return `${browser ?? "Unknown browser"} · ${os ?? "Unknown device"}`
}
