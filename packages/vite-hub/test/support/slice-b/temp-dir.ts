import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished } from "vitest"

import { nuxtFixture } from "../nuxt-nitro-build.ts"

export async function tempDir(prefix: string, parent = tmpdir()): Promise<string> {
  const directory = await mkdtemp(join(parent, prefix))
  onTestFinished(() => rm(directory, { force: true, maxRetries: 3, recursive: true }))
  return directory
}

export async function tempNuxtFixture(): ReturnType<typeof nuxtFixture> {
  const fixture = await nuxtFixture()
  onTestFinished(() => rm(fixture.root, { force: true, maxRetries: 3, recursive: true }))
  return fixture
}
