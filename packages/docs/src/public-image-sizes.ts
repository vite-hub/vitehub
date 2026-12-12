/* Index the dimensions of public images. The first directory with a readable image at a URL supplies its size. */
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join, sep } from "node:path"

import { sizeOf } from "comark-zoom/size"

import type { DocsImageSizes } from "./markdown.ts"

const pictures = /\.(?:avif|gif|jpe?g|png|svg|webp)$/i

export async function publicImageSizes(dirs: string[]): Promise<DocsImageSizes> {
  const sizes: Record<string, [number, number]> = {}
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    for (const file of await readdir(dir, { recursive: true })) {
      const path = encodeURI(`/${file.split(sep).join("/")}`)
      if (!pictures.test(file) || Object.hasOwn(sizes, path)) continue
      const size = await sizeOf(await readFile(join(dir, file)))
      if (size) sizes[path] = [size.width, size.height]
    }
  }
  return sizes
}
