import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { buildRegistry, ports } from "./registry.ts";
import { registrySource } from "./source.ts";

const out = fileURLToPath(new URL("../../../docs/public/r/", import.meta.url));

rmSync(out, { force: true, recursive: true });
for (const framework of ["vue", ...ports] as const) {
  for (const [name, content] of Object.entries(buildRegistry(registrySource, framework))) {
    mkdirSync(dirname(`${out}${name}`), { recursive: true });
    writeFileSync(`${out}${name}`, content);
  }
}
