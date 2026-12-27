import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RegistrySource } from "./registry.ts";

const ui = fileURLToPath(new URL("../", import.meta.url));

export const registrySource: RegistrySource = {
  list: (directory) => (existsSync(`${ui}${directory}`) ? readdirSync(`${ui}${directory}`, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name) : []),
  read: (path) => readFileSync(`${ui}${path}`, "utf8"),
};
