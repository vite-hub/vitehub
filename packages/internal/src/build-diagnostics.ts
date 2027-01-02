import { defineDiagnostics } from "nostics"
import { diagnosticMessage } from "./diagnostics.ts"

const dynamicError = { why: diagnosticMessage }

export const buildDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    INTERNAL_B0001: { ...dynamicError, fix: "Give the resource that the message names another name or binding in the `vitehub()` options of its feature, so that two different Cloudflare resources do not share one name." },
    INTERNAL_B0015: { ...dynamicError, fix: "Install one version of the package that the message names, for example with `pnpm dedupe` or an `overrides` entry in `package.json`." },
    INTERNAL_B0016: { ...dynamicError, fix: "Correct the field that the message names in the `package.json` of a runtime dependency of the app, such as a workspace package, or run `pnpm install` again to restore an installed package." },
    INTERNAL_B0017: { ...dynamicError, fix: "Correct the field that the message names in the `package.json` of a runtime dependency of the app, such as a workspace package, or run `pnpm install` again to restore an installed package." },
    INTERNAL_B0018: { ...dynamicError, fix: "Correct the field that the message names in the `package.json` of a runtime dependency of the app, such as a workspace package, or run `pnpm install` again to restore an installed package." },
    INTERNAL_B0019: { ...dynamicError, fix: "Correct the field that the message names in the `package.json` of a runtime dependency of the app, such as a workspace package, or run `pnpm install` again to restore an installed package." },
    INTERNAL_B0020: { ...dynamicError, fix: "Correct the field that the message names in the `package.json` of a runtime dependency of the app, such as a workspace package, or run `pnpm install` again to restore an installed package." },
    INTERNAL_B0021: { ...dynamicError, fix: "Install the package that the message names in the app, for example with `pnpm add <name>`, then build again." },
    INTERNAL_B0022: { ...dynamicError, fix: "Install one version of the package that the message names, for example with `pnpm dedupe` or an `overrides` entry in `package.json`." },
    INTERNAL_B0025: { ...dynamicError, fix: "Replace the `new URL(\"./...\", import.meta.url)` in the project-root `main.ts`, or in a Schedule file of `server/schedules/` and the files it imports, with a static `import` of that file." },
    INTERNAL_B0026: { ...dynamicError, fix: "Replace the computed `import()` in the project-root `main.ts`, or in a Schedule file of `server/schedules/` and the files it imports, with a static `import` or with `import(\"<literal path>\")`." },
    INTERNAL_B0027: { ...dynamicError, fix: "Replace the computed `require()` in the project-root `main.ts`, or in a Schedule file of `server/schedules/` and the files it imports, with a static `import`." },
    INTERNAL_B0028: { ...dynamicError, fix: "Wait for the other build of this app to finish, or stop the process that the message names, then build again." },
    INTERNAL_B0029: { ...dynamicError, fix: "Stop the other builds that write the same Deno output folder, delete the `.vitehub-lock` folder next to that output folder, such as `.output.vitehub-lock`, then build again." },
    INTERNAL_B0031: { ...dynamicError, fix: "Import `./schedule/deno-cron.mjs` at the top level of the project-root `main.ts`, for example with `await import(new URL(\"./schedule/deno-cron.mjs\", import.meta.url).href)` outside any condition." },
    INTERNAL_B0032: { ...dynamicError, fix: "Import `./server/index.mjs` at the top level of the project-root `main.ts`, for example with `await import(new URL(\"./server/index.mjs\", import.meta.url).href)` outside any condition." },
    INTERNAL_B0035: { ...dynamicError, fix: "Delete the provider output folder that holds the file that the message names, such as `dist/<app>` for Cloudflare, and build again." },
    INTERNAL_B0039: { ...dynamicError, fix: "Fix the build error that ViteHub showed before this one. ViteHub stops writing the provider output when another part of the build fails." },
    INTERNAL_B0040: { ...dynamicError, fix: "Remove the custom Nitro `entryFileNames` output option, so that the Nitro preset of the host writes the server entry that the message names in the Nitro `output.serverDir`." },
    INTERNAL_B0043: { ...dynamicError, fix: "Delete the build output folder, such as `.output` or `.vercel/output`, and build again." },
    INTERNAL_B0046: { ...dynamicError, fix: "Install the package that the message names in the app, for example with `pnpm add <name>`, then build again." },
    INTERNAL_B0047: { ...dynamicError, fix: "Correct the `package.json` file that the message names so that it holds one JSON object, or run `pnpm install` again to restore an installed package." },
    INTERNAL_B0051: {
      why: ({ field, generated, name, path, project, scope }: { field: string, generated: string, name: string, path: string, project: string, scope: string }) => `The Cloudflare ${path} entry "${name}"${scope} is written by ViteHub and by the project's Wrangler config with a different ${field}: ${generated} and ${project}.`,
      fix: "Remove the entry from the project's Wrangler config, since ViteHub writes it, or give one of them another name.",
    },
    INTERNAL_C0001: { ...dynamicError, fix: "Rename or remove one of the two files that the message lists. ViteHub takes the Definition name from the file path." },
    INTERNAL_C0002: { ...dynamicError, fix: "Rename or remove one of the two files that the message lists. ViteHub takes the Definition name from the file path." },
    INTERNAL_DENO_SERVER_DIR_UNSUPPORTED: {
      why: ({ expected, serverDir }: { expected: string, serverDir: string }) => `[vitehub] The "deno" host starts the server from ${expected}, and the Nitro \`output.serverDir\` of this build is ${serverDir}.`,
      fix: "Remove the `output.serverDir` option from the Nitro config, so that Nitro writes the server to the `server` folder of its output folder.",
    },
    INTERNAL_R0001: { ...dynamicError, fix: "Set `host` in `vitehub()`, or in the `vitehub` options of `nuxt.config.ts`, to `aws-lambda`, `cloudflare`, `deno`, `netlify`, `node`, or `vercel`. Or remove `host` so that ViteHub finds the host from the environment." },
    INTERNAL_R0002: { ...dynamicError, fix: ({ fix }: { message?: unknown, fix?: string }) => fix ?? "Build for a host that provides this capability, or set the option named in the message to `false`." },
    INTERNAL_RUNNER_NAME_INVALID: {
      why: ({ runner }: { runner: string }) => `[vitehub] VITEHUB_RUNNER=${JSON.stringify(runner)} is not a runner name.`,
      fix: "Set `VITEHUB_RUNNER` to the `runner` of an Agent or a Schedule. A runner name has lowercase letters and digits, with single dashes between them, such as `home` or `build-box`.",
    },
    INTERNAL_RUNTIME_PACKAGE_VERSION_CONFLICT: {
      why: ({ first, name, second }: { first: string, name: string, second: string }) => `[vitehub] One server function needs ${name} from two installations: ${first} and ${second}.`,
      fix: "Install one version of the package that the message names, for example with `pnpm dedupe` or an `overrides` entry in `package.json`, then build again.",
    },
  },
})
