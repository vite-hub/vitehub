import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { componentName } from "./entries.ts";
import { ports, registryItems } from "../registry/registry.ts";
import type { Port } from "../registry/registry.ts";
import { registrySource } from "../registry/source.ts";

const out = fileURLToPath(new URL("./.generated/", import.meta.url));

export function generate(): Record<Port, string[]> {
  rmSync(out, { force: true, recursive: true });
  const examples: Record<Port, string[]> = { react: [], svelte: [] };
  for (const port of ports) {
    for (const item of registryItems(registrySource, port, { unfinished: true }).items) {
      if (item.name.startsWith("example-")) examples[port].push(item.name.slice("example-".length));
      for (const file of item.files ?? []) {
        mkdirSync(dirname(`${out}${port}/${file.path}`), { recursive: true });
        writeFileSync(`${out}${port}/${file.path}`, file.content ?? "");
      }
    }
  }
  const ported = [...new Set(ports.flatMap((port) => examples[port]))].sort();
  const fixtures = readdirSync(new URL("./fixtures/", import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const port of ports) examples[port].push(...fixtures);
  const imports = [
    ...ported.map((name) => `  ${JSON.stringify(name)}: () => import("../../registry/example-${name}/${componentName(name)}.vue"),\n`),
    ...fixtures.map((name) => `  ${JSON.stringify(name)}: () => import("../fixtures/${name}/${componentName(name)}.vue"),\n`),
  ];
  writeFileSync(`${out}vue.ts`, `import type { Component } from "vue";\n\nexport const examples: Record<string, () => Promise<{ default: Component }>> = {\n${imports.join("")}};\n`);
  return examples;
}

if (import.meta.main) generate();
