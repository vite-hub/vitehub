import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { addTemplate, defineNuxtModule } from "nuxt/kit";
import { capabilityReferences } from "./capability-references.ts";
import { createDocsRedirectRouteRules } from "./redirects.ts";

export default defineNuxtModule({
  meta: {
    name: "vitehub-docs",
  },
  async setup(_options, nuxt) {
    execFileSync(process.execPath, [resolve(nuxt.options.rootDir, "../packages/ui/registry/build.ts")], { stdio: "inherit" });
    const references = await capabilityReferences();
    nuxt.options.alias["#vitehub-capability-references"] = addTemplate({
      filename: "vitehub/capability-references.mjs",
      write: true,
      getContents: () => `export default ${JSON.stringify(references)};\n`,
    }).dst;
    nuxt.options.routeRules = { ...createDocsRedirectRouteRules(), ...nuxt.options.routeRules };
  },
});
