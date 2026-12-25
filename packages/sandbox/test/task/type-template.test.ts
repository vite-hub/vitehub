import { join } from "node:path"

import {
  createProgram,
  flattenDiagnosticMessageText,
  getPreEmitDiagnostics,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
} from "typescript"
import { describe, expect, it } from "vitest"

import { writeFiles } from "../support/fs.ts"
import { tempRoot } from "../support/temp-root.ts"
import { createSandboxTaskTypeTemplateContents } from "../../src/task/type-template.ts"

describe("createSandboxTaskTypeTemplateContents", () => {
  it("type-checks inferred function payloads and results", async () => {
    const root = await tempRoot("vitehub-sandbox-task-types-")
    const callable = join(root, "callable.ts")
    const zeroArgument = join(root, "zero-argument.ts")
    const generated = join(root, "sandbox-task.d.ts")
    const assertions = join(root, "assertions.ts")
    const stubs = join(root, "stubs.d.ts")
    await writeFiles(root, {
      "callable.ts": "export default async function (payload: { image: Blob }) { return { size: payload.image.size } }\n",
      "zero-argument.ts": "export default async function () { return 'ready' as const }\n",
      "stubs.d.ts": "declare module '@vite-hub/sandbox/task' { export interface SandboxTaskDefinitionBundle {} export interface SandboxTaskDefinitionOptions {} }\n",
      "sandbox-task.d.ts": createSandboxTaskTypeTemplateContents([
        { handler: callable, kind: "package-entry", name: "callable" },
        { handler: zeroArgument, kind: "package-entry", name: "zero-argument" },
      ]),
      "assertions.ts": [
        `type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false`,
        `type Assert<T extends true> = T`,
        `type Definitions = import("#vitehub-sandbox-task-registry").SandboxTaskDefinitionModules`,
        `type CallablePayload = Assert<Equal<Definitions["callable"]["payload"], { image: Blob }>>`,
        `type CallableResult = Assert<Equal<Definitions["callable"]["result"], { size: number }>>`,
        `type ZeroArgumentPayload = Assert<Equal<Definitions["zero-argument"]["payload"], unknown>>`,
        `type ZeroArgumentResult = Assert<Equal<Definitions["zero-argument"]["result"], "ready">>`,
        `export type Assertions = CallablePayload | CallableResult | ZeroArgumentPayload | ZeroArgumentResult`,
        ``,
      ].join("\n"),
    })

    const program = createProgram({
      options: {
        allowImportingTsExtensions: true,
        module: ModuleKind.ESNext,
        moduleResolution: ModuleResolutionKind.Bundler,
        noEmit: true,
        skipLibCheck: false,
        strict: true,
        target: ScriptTarget.ES2023,
      },
      rootNames: [assertions, callable, generated, stubs, zeroArgument],
    })
    expect(getPreEmitDiagnostics(program).map(diagnostic => flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
  })
})
