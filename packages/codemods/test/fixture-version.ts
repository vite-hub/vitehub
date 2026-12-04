import packageJson from "../package.json" with { type: "json" }

const vitehubRange = new RegExp(`("(?:vite-hub|@vite-hub/[^"]+)": )"\\^${packageJson.version.replaceAll(".", "\\.")}"`, "g")

export function withVersionPlaceholder(text: string | null): string | null {
  return text === null ? null : text.replace(vitehubRange, `$1"^<version>"`)
}

export const codemodsRange = `^${packageJson.version}`
