import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import * as vue from "vue"
import { compileScript, parse, type SFCScriptCompileOptions } from "vue/compiler-sfc"

const runtimeAppDir = resolve(import.meta.dirname, "../../runtime/app")

export const NuxtLinkStub = vue.defineComponent({
  props: {
    to: { type: String, default: undefined },
    href: { type: String, default: undefined },
  },
  setup(props, { attrs, slots }) {
    return () => vue.h("a", { ...attrs, href: props.to ?? props.href }, slots.default?.())
  },
})

export function transpileCjs(source: string): string {
  return transpileModule(source, {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext },
  }).outputText
}

export function evalCjs<T extends Record<string, unknown>>(
  code: string,
  imports: Record<string, unknown>,
  globals: Record<string, unknown> = {},
): T {
  const exports = {} as T
  const context = Object.defineProperties({
    exports,
    require: (id: string) => {
      if (id in imports) return imports[id]
      throw new Error(`Unexpected module import: ${id}`)
    },
  }, Object.getOwnPropertyDescriptors(globals))
  runInNewContext(code, context)
  return exports
}

export function evalTsModule<T extends Record<string, unknown>>(
  source: string,
  imports: Record<string, unknown>,
  globals: Record<string, unknown> = {},
): T {
  return evalCjs<T>(transpileCjs(source), imports, globals)
}

export function compileRuntimeSfc(
  relativePath: string,
  options: {
    id?: string
    inlineTemplate?: boolean
    isProd?: boolean
    templateOptions?: SFCScriptCompileOptions["templateOptions"]
    transform?: (script: string) => string
  } = {},
): string {
  const filename = resolve(runtimeAppDir, relativePath)
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename })
  const compiled = compileScript(descriptor, {
    id: options.id ?? filename,
    inlineTemplate: options.inlineTemplate ?? true,
    isProd: options.isProd,
    templateOptions: options.templateOptions,
  }).content
  return transpileCjs(options.transform ? options.transform(compiled) : compiled)
}

export function loadRuntimeComponent(
  relativePath: string,
  imports: Record<string, unknown>,
  globals: Record<string, unknown> = {},
  options?: Parameters<typeof compileRuntimeSfc>[1],
): vue.Component {
  const code = compileRuntimeSfc(relativePath, options)
  return evalCjs<{ default: vue.Component }>(code, { vue, ...imports }, { ...vue, ...globals }).default
}

export function loadRuntimeModule<T extends Record<string, unknown>>(
  relativePath: string,
  imports: Record<string, unknown>,
  globals: Record<string, unknown> = {},
  transform?: (source: string) => string,
): T {
  const source = readFileSync(resolve(runtimeAppDir, relativePath), "utf8")
  return evalTsModule<T>(transform ? transform(source) : source, imports, globals)
}
