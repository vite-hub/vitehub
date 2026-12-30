/* Index the dimensions of public images. The first directory with a readable image at a URL supplies its size. */
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join, sep } from "node:path"

import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { sizeOf } from "comark-zoom/size"

import type { DocsImageSizes } from "./markdown.ts"

const pictures = /\.(?:avif|gif|jpe?g|png|svg|webp)$/i
const IMAGE_SIZE_CONCURRENCY = 16

export async function publicImageSizes(dirs: string[]): Promise<DocsImageSizes> {
  const sizes: Record<string, [number, number]> = {}
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    const entries = (await readdir(dir, { recursive: true }))
      .filter(file => pictures.test(file))
      .sort()
      .map(file => ({ file, path: encodeURI(`/${file.split(sep).join("/")}`) }))
      .filter(({ path }) => !Object.hasOwn(sizes, path))
    const measured = await mapWithLimit(entries, IMAGE_SIZE_CONCURRENCY, async ({ file, path }) => {
      const size = await sizeOf(await readFile(join(dir, file)))
      return size ? [path, [size.width, size.height]] as const : undefined
    })
    for (const entry of measured) {
      if (entry && !Object.hasOwn(sizes, entry[0])) sizes[entry[0]] = [entry[1][0], entry[1][1]]
    }
  }
  return sizes
}
