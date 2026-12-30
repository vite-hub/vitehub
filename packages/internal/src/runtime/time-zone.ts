const slashlessIanaTimeZones = new Set([
  "CET",
  "CST6CDT",
  "Cuba",
  "EET",
  "EST",
  "EST5EDT",
  "Egypt",
  "Eire",
  "Factory",
  "GB",
  "GB-Eire",
  "GMT",
  "GMT+0",
  "GMT-0",
  "GMT0",
  "Greenwich",
  "HST",
  "Hongkong",
  "Iceland",
  "Iran",
  "Israel",
  "Jamaica",
  "Japan",
  "Kwajalein",
  "Libya",
  "MET",
  "MST",
  "MST7MDT",
  "NZ",
  "NZ-CHAT",
  "Navajo",
  "PRC",
  "PST8PDT",
  "Poland",
  "Portugal",
  "ROC",
  "ROK",
  "Singapore",
  "Turkey",
  "UCT",
  "UTC",
  "Universal",
  "W-SU",
  "WET",
  "Zulu",
])

const validTimeZones = new Set<string>()

export function isIanaTimeZone(timeZone: unknown): timeZone is string {
  if (
    typeof timeZone !== "string" ||
    (!timeZone.includes("/") && !slashlessIanaTimeZones.has(timeZone))
  ) {
    return false
  }
  if (validTimeZones.has(timeZone)) return true
  try {
    new Intl.DateTimeFormat("en-US", { timeZone })
  }
  catch {
    return false
  }
  if (validTimeZones.size >= 512) {
    const oldest = validTimeZones.values().next().value
    if (oldest !== undefined) validTimeZones.delete(oldest)
  }
  validTimeZones.add(timeZone)
  return true
}
