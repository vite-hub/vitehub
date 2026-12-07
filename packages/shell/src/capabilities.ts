import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { ShellBoundary, ShellCapabilities, ShellDriver } from "./runtime/types.ts"

const justBash = {
  processes: "Just Bash runs each command in memory and returns when it ends. It has no background processes.",
  streaming: "Just Bash gives the output of a command after the command ends.",
}

export function justBashCapabilities(writable: boolean): ShellCapabilities {
  return writable
    ? defineDriverCapabilities("just-bash", { processes: false, streaming: false, write: true }, justBash)
    : defineDriverCapabilities("just-bash", { processes: false, streaming: false, write: false }, {
        ...justBash,
        write: "The Workspace is mounted read-only. Pass `mode: \"write\"` to `useShell()` to let commands change files.",
      })
}

function boundaryCapabilities(boundary: ShellBoundary, startProcess: boolean): ShellCapabilities {
  const flags = { processes: startProcess && boundary.processes.background, streaming: boundary.streaming, write: boundary.filesystem.writable }
  return defineDriverCapabilities("custom", flags, {
    processes: flags.processes ? "The custom driver has `startProcess()`." : "The custom driver has no `startProcess()`, or its `boundary.processes.background` is `false`.",
    streaming: flags.streaming ? "The custom driver declares `boundary.streaming: true`." : "The custom driver declares `boundary.streaming: false`, so it gives the output after the command ends.",
    write: flags.write ? "The custom driver declares `boundary.filesystem.writable: true`." : "The custom driver declares `boundary.filesystem.writable: false`, so commands cannot change files.",
  })
}

export function driverCapabilities(driver: ShellDriver): ShellCapabilities {
  return driver.capabilities ?? boundaryCapabilities(driver.boundary, Boolean(driver.startProcess))
}
