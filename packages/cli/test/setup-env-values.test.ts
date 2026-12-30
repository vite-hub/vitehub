import { join } from "node:path"

import { expect, it } from "vitest"

import { readLocalEnvValues } from "../src/setup/env.ts"
import { createProject } from "./support/temp.ts"

it.each([
  "${BASE.KEY}",
  "${DOLLAR}TOKEN",
  "${UNSET:-${BASE.KEY}}",
  "$LINK",
])("keeps the files of Vite's resolved %s value", async (reference) => {
  const root = await createProject({
    ".env": "BASE.KEY=canary\nTOKEN=canary\n",
    ".env.production": `DOLLAR=$\nAPI_KEY=${reference}\n`,
  }, "vitehub-env-values-")
  const values = await readLocalEnvValues(root, root, "production", { LINK: "${DOLLAR}TOKEN" })
  expect(values.get("API_KEY")).toEqual({
    encrypted: false,
    value: "canary",
    source: ".env.production",
    files: expect.arrayContaining([join(root, ".env"), join(root, ".env.production")]),
  })
})
