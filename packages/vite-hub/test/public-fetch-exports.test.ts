import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { it } from "vitest"

const execFileAsync = promisify(execFile)

it.each([
  ["node", "fetch.node.js"],
  ["workerd", "fetch.js"],
  ["edge-light", "fetch.js"],
])("loads the same %s publicFetch from both built packages", async (condition, entry) => {
  await execFileAsync(process.execPath, [
    ...(condition === "node" ? [] : [`--conditions=${condition}`]),
    "--input-type=module",
    "--eval",
    `
      import assert from "node:assert/strict";
      import { publicFetch as runtimeFetch } from "@vite-hub/runtime/fetch";
      import { publicFetch as umbrellaFetch } from "vite-hub/runtime/fetch";
      assert.equal(typeof runtimeFetch, "function");
      assert.equal(umbrellaFetch, runtimeFetch);
      assert.ok(import.meta.resolve("@vite-hub/runtime/fetch").endsWith("/dist/" + process.argv[1]));
    `,
    entry,
  ], { cwd: new URL("../", import.meta.url) })
})
