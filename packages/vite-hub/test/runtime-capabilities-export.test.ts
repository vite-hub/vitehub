import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { it } from "vitest"

const execFileAsync = promisify(execFile)

it("gives an adapter outside ViteHub its own driver name and reason in the unsupported error", async () => {
  await execFileAsync(process.execPath, [
    "--input-type=module",
    "--eval",
    `
      import assert from "node:assert/strict";
      import { defineDriverCapabilities as runtimeDefine } from "@vite-hub/runtime/capabilities";
      import { defineDriverCapabilities, unsupportedOperation } from "vite-hub/runtime/capabilities";
      assert.equal(defineDriverCapabilities, runtimeDefine);
      const capabilities = defineDriverCapabilities("pigeon", { send: true, thread: false }, { thread: "A pigeon carries one message." });
      assert.equal(unsupportedOperation("CHANNEL", capabilities, "thread").why, "The pigeon driver cannot run \`thread\`. A pigeon carries one message.");
    `,
  ], { cwd: new URL("../", import.meta.url) })
})
