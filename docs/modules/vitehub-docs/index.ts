import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Nuxt } from "nuxt/schema";
import { addTemplate, defineNuxtModule } from "nuxt/kit";
import { cmsAvailability } from "../../app/components/landing/cms-availability.ts";
import { capabilityReferences } from "./capability-references.ts";
import { createDocsRedirectRouteRules } from "./redirects.ts";
import { releases } from "./release-data.ts";
import { templateArchive } from "./templates.ts";
import { uiRegistry } from "./ui-registry.ts";

type RedirectRouteRules = ReturnType<typeof createDocsRedirectRouteRules>;

interface NitroRouteRuleEntry {
  route: string;
}

interface NitroRedirectInstance {
  options?: {
    routeRules?: Record<string, unknown>;
  };
  routing?: {
    routeRules?: {
      routes: NitroRouteRuleEntry[];
    };
  };
}

function omitRouteRules<T extends Record<string, unknown>>(rules: T, excluded: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(rules).filter(([path]) => !excluded.has(path)));
}

function withExcludedServerRedirects<T>(
  nuxt: Pick<Nuxt, "options">,
  nitro: NitroRedirectInstance | undefined,
  excluded: ReadonlySet<string>,
  run: () => T,
): T {
  const matcher = nitro?.routing?.routeRules;
  if (matcher) {
    const previousDescriptor = Object.getOwnPropertyDescriptor(matcher, "routes");
    const filteredRoutes = matcher.routes.filter(entry => !excluded.has(entry.route));
    Object.defineProperty(matcher, "routes", { value: filteredRoutes, configurable: true });
    try {
      return run();
    } finally {
      if (previousDescriptor) Object.defineProperty(matcher, "routes", previousDescriptor);
      else Reflect.deleteProperty(matcher, "routes");
    }
  }

  if (nitro?.options?.routeRules) {
    const previousRules = nitro.options.routeRules;
    nitro.options.routeRules = omitRouteRules(previousRules, excluded);
    try {
      return run();
    } finally {
      nitro.options.routeRules = previousRules;
    }
  }

  const previousRules = nuxt.options.routeRules;
  if (!previousRules) return run();
  nuxt.options.routeRules = omitRouteRules(previousRules, excluded) as Nuxt["options"]["routeRules"];
  try {
    return run();
  } finally {
    nuxt.options.routeRules = previousRules;
  }
}

export function registerDocsRedirects(nuxt: Nuxt, redirectRules: RedirectRouteRules = createDocsRedirectRouteRules()) {
  const existingRules = nuxt.options.nitro.routeRules ?? {};
  const serverOnlyPaths = new Set(Object.keys(redirectRules).filter(path => !(path in existingRules)));
  nuxt.options.nitro.routeRules = { ...redirectRules, ...existingRules };

  let nitroInstance: NitroRedirectInstance | undefined;
  nuxt.hook("nitro:init", (nitro) => {
    nitroInstance = nitro as unknown as NitroRedirectInstance;
  });

  nuxt.hook("modules:done", () => {
    nuxt.hook("pages:extend", (pages) => {
      for (let index = pages.length - 1; index >= 0; index--) {
        const page = pages[index];
        if (page && serverOnlyPaths.has(page.path) && page.file?.includes("component-stub")) {
          pages.splice(index, 1);
        }
      }
    });
  });

  nuxt.hook("app:templates", (app) => {
    const routeRulesTemplate = app.templates.find(template => template.filename === "route-rules.mjs");
    const originalGetContents = routeRulesTemplate?.getContents;
    if (!routeRulesTemplate || !originalGetContents) return;

    routeRulesTemplate.getContents = data =>
      withExcludedServerRedirects(nuxt, nitroInstance, serverOnlyPaths, () => originalGetContents(data));
  });
}

export default defineNuxtModule({
  meta: {
    name: "vitehub-docs",
  },
  async setup(_options, nuxt) {
    execFileSync(process.execPath, [resolve(nuxt.options.rootDir, "../packages/ui/registry/build.ts")], { stdio: "inherit" });
    nuxt.options.alias["#vitehub-ui-registry"] = addTemplate({
      filename: "vitehub/ui-registry.mjs",
      write: true,
      getContents: () => `export default ${JSON.stringify(uiRegistry(nuxt.options.rootDir))};\n`,
    }).dst;
    if (cmsAvailability(nuxt.options.dev) !== "preview") {
      const archives = resolve(nuxt.options.rootDir, "node_modules/.cache/template-archives");
      await mkdir(archives, { recursive: true });
      await writeFile(resolve(archives, "cms.zip"), await templateArchive(nuxt.options.rootDir, "cms"));
      nuxt.options.nitro.publicAssets ??= [];
      nuxt.options.nitro.publicAssets.push({ baseURL: "/examples", dir: archives, fallthrough: true });
    }
    const references = await capabilityReferences();
    nuxt.options.alias["#vitehub-capability-references"] = addTemplate({
      filename: "vitehub/capability-references.mjs",
      write: true,
      getContents: () => `export default ${JSON.stringify(references)};\n`,
    }).dst;
    nuxt.options.alias["#vitehub-releases"] = addTemplate({
      filename: "vitehub/releases.mjs",
      write: true,
      getContents: () => `export default ${JSON.stringify(releases)};\n`,
    }).dst;
    registerDocsRedirects(nuxt);
  },
});
