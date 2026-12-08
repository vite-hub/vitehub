import { defineDiagnostics } from "nostics"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const sandboxTaskErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/sandbox/diagnostics",
  codes: {
    SANDBOX_TASK_R0001: { ...dynamicError, fix: "Add a `package.json` between the Definition file and the project root, or remove `project: true` from `defineSandboxTask()`." },
    SANDBOX_TASK_R0002: { ...dynamicError, fix: "Remove `project: false` from `defineSandboxTask()` so that the Sandbox installs the package, or import only modules that ViteHub can bundle." },
    SANDBOX_TASK_R0003: { ...dynamicError, fix: "Install `@cloudflare/sandbox` 1.x in the app, for example `pnpm add @cloudflare/sandbox`." },
    SANDBOX_TASK_R0004: { ...dynamicError, fix: "Install `@cloudflare/sandbox` again, for example `pnpm add @cloudflare/sandbox`. Its `package.json` must have a `version`." },
    SANDBOX_TASK_R0006: { ...dynamicError, fix: "Remove `exports` from the Wrangler config, or declare the Sandbox Durable Object class, binding, and migration in it yourself." },
    SANDBOX_TASK_R0007: { ...dynamicError, fix: "Set `migrationTag` in `vitehub({ sandbox: { tasks: { migrationTag } } })` or `hubSandboxTask()` to a tag that the Wrangler `migrations` do not use yet, for example `\"vitehub-sandbox-v1\"`." },
    SANDBOX_TASK_R0008: { ...dynamicError, fix: "Set `binding` in `vitehub({ sandbox: { tasks: { binding } } })` or `hubSandboxTask()` to a name that no other Durable Object binding uses, or rename the other binding in the Wrangler config." },
    SANDBOX_TASK_C0001: {
      ...dynamicError,
      fix: "Write each array item in the `defineSandboxTask()` options as a literal value, without spread items or empty slots.",
    },
    SANDBOX_TASK_C0002: {
      ...dynamicError,
      fix: "Write each object in the `defineSandboxTask()` options with `key: value` pairs only, without spread, shorthand properties, methods, or accessors.",
    },
    SANDBOX_TASK_C0003: {
      ...dynamicError,
      fix: "Write each key in the `defineSandboxTask()` options as a name or a string literal, such as `env: { API_URL: \"https://example.com\" }`. Do not use computed or numeric keys.",
    },
    SANDBOX_TASK_C0004: {
      ...dynamicError,
      fix: "Write each option value in `defineSandboxTask()` as a literal: a string, number, boolean, `null`, array, or object. Do not use variables, calls, or `process.env` reads.",
    },
    SANDBOX_TASK_C0005: {
      ...dynamicError,
      fix: "Pass one object literal to `defineSandboxTask()` in the default export, such as `export default defineSandboxTask({ run })`.",
    },
    SANDBOX_TASK_C0006: {
      ...dynamicError,
      fix: "Write each option of `defineSandboxTask()` as `key: value` with a name or string key, without spread, computed keys, or accessors. Only `run` can be a shorthand property or a method.",
    },
    SANDBOX_TASK_C0007: {
      ...dynamicError,
      fix: "Write `timeout`, `env`, `transfer`, and `project` in `defineSandboxTask()` as `key: value` with a literal value. Only `run` can be a method.",
    },
    SANDBOX_TASK_C0008: {
      ...dynamicError,
      fix: "Set `project` in `defineSandboxTask()` to the literal `true` or `false`, or remove it to detect project use automatically.",
    },
    SANDBOX_TASK_C0009: {
      ...dynamicError,
      fix: "Add a `run` function to `defineSandboxTask()`, such as `defineSandboxTask({ run: async (payload) => { ... } })`.",
    },
    SANDBOX_TASK_R0009: { ...dynamicError, fix: "Keep one entrypoint in the Sandbox package that the message names: `index.ts`, `index.mts`, `index.js`, or `index.mjs`. Remove the others." },
    SANDBOX_TASK_R0010: { ...dynamicError, fix: "Add one ESM entrypoint to the Sandbox package that the message names: `index.ts`, `index.mts`, `index.js`, or `index.mjs`." },
    SANDBOX_TASK_R0011: { ...dynamicError, fix: "Make the options of the Sandbox Task Definition that the message names JSON-serializable. Remove functions, class instances, and cycles; `error.cause` shows the failure." },
    SANDBOX_TASK_R0012: { ...dynamicError, fix: "Set `driver` to `\"cloudflare\"` or `\"vercel\"` in `vitehub({ sandbox: { tasks: { driver } } })` or `hubSandboxTask()`, because this host has no built-in Sandbox driver." },
    SANDBOX_TASK_R0013: { ...dynamicError, fix: "Rename one of the two Sandbox Task Definitions that the message names, so that their names do not map to the same file." },
    SANDBOX_TASK_R0015: { ...dynamicError, fix: "Check that the file that the message names exists in the Sandbox package, and that no ignore file removes it from the project." },
    SANDBOX_TASK_R0016: { ...dynamicError, fix: "Make the `package.json` that the message names valid JSON. `error.cause` shows the parse error." },
    SANDBOX_TASK_R0017: { ...dynamicError, fix: "Set `\"type\": \"module\"` in the `package.json` that the message names." },
    SANDBOX_TASK_R0018: { ...dynamicError, fix: "Build the workspace dependency that the message names to JavaScript, and point its `exports`, `imports`, or `main` at the built files, not at `.ts` source." },
    SANDBOX_TASK_R0019: { ...dynamicError, fix: "Build the workspace dependency that the message names to JavaScript, and point its `exports`, `imports`, or `main` at the built files, not at `.ts` source." },
    SANDBOX_TASK_R0020: { ...dynamicError, fix: "Build the workspace dependency that the message names to JavaScript, and point its `exports`, `imports`, or `main` at the built files, not at `.ts` source." },
    SANDBOX_TASK_R0021: { ...dynamicError, fix: "Correct the TypeScript syntax errors that the message lists in the module that it names." },
    SANDBOX_TASK_R0022: { ...dynamicError, fix: "Replace `require()`, `module.exports`, and `exports` in the module that the message names with `import` and `export`." },
    SANDBOX_TASK_R0023: { ...dynamicError, fix: "Use a string literal in `import()` in the module that the message names, for example `import(\"./worker.ts\")`." },
    SANDBOX_TASK_R0024: { ...dynamicError, fix: "Replace the `#` import alias with a relative import, such as `./lib/util.ts`." },
    SANDBOX_TASK_R0025: { ...dynamicError, fix: "Replace the import of the package's own name with a relative import, such as `./lib/util.ts`." },
    SANDBOX_TASK_R0026: { ...dynamicError, fix: "Replace the absolute path or URL import with a relative import inside the package, or with a package dependency that ships JavaScript." },
    SANDBOX_TASK_R0027: { ...dynamicError, fix: "Move the imported file into the Sandbox package, or add it as a package dependency that ships JavaScript." },
    SANDBOX_TASK_R0028: { ...dynamicError, fix: "Write the import with the extension of a file that exists in the package, for example `./util.ts` instead of `./util`." },
    SANDBOX_TASK_R0029: { ...dynamicError, fix: "Convert the imported `.cjs` or `.cts` module to ESM with a `.js`, `.mjs`, `.ts`, or `.mts` extension." },
    SANDBOX_TASK_R0030: { ...dynamicError, fix: "Move the JSX code out of the Sandbox package, or compile it to JavaScript first." },
    SANDBOX_TASK_R0031: { ...dynamicError, fix: "Use `import type` for the declaration file that the message names." },
    SANDBOX_TASK_R0032: { ...dynamicError, fix: "Rename the `.mjs` file that the message names. ViteHub writes the compiled JavaScript of the `.ts` module next to it with that name." },
    SANDBOX_TASK_R0033: { ...dynamicError, fix: "Another build or dev server holds the Sandbox runtime lock in the directory that the message names. Wait for it to end or stop it, then build again." },
    SANDBOX_TASK_R0034: { ...dynamicError, fix: "Another build or dev server changed the Sandbox runtime lock in the directory that the message names. Run one build or dev server at a time for that directory, then build again." },
    SANDBOX_TASK_R0035: { ...dynamicError, fix: "Another build or dev server changed the Sandbox runtime lock in the directory that the message names. Run one build or dev server at a time for that directory, then build again." },
    SANDBOX_TASK_R0036: { ...dynamicError, fix: "Another build or dev server changed the Sandbox runtime lock in the directory that the message names. Run one build or dev server at a time for that directory, then build again." },
    SANDBOX_TASK_R0037: { ...dynamicError, fix: "Another build or dev server changed the Sandbox runtime lock in the directory that the message names. Run one build or dev server at a time for that directory, then build again." },
    SANDBOX_TASK_R0038: { ...dynamicError, fix: "Another build or dev server changed the Sandbox runtime lock in the directory that the message names. Run one build or dev server at a time for that directory, then build again." },
    SANDBOX_TASK_R0039: { ...dynamicError, fix: "Another build or dev server changed the Sandbox runtime lock in the directory that the message names. Run one build or dev server at a time for that directory, then build again." },
    SANDBOX_TASK_R0041: { ...dynamicError, fix: "Another build or dev server changed the Sandbox runtime during activation. Run one build or dev server at a time for the project, then build again." },
    SANDBOX_TASK_R0042: { ...dynamicError, fix: "Set `sandbox.tasks` in `vitehub()`, or the options of `hubSandboxTask()`, to an object such as `{ driver: \"vercel\" }`, or to `false`." },
    SANDBOX_TASK_R0045: { ...dynamicError, fix: "Remove the duplicate Cloudflare entry that the message names from the Wrangler config, or give both entries the same values." },
    SANDBOX_TASK_R0046: { ...dynamicError, fix: "Add a Wrangler migration with `new_sqlite_classes` for each Durable Object class that the message names." },
    SANDBOX_TASK_C0010: {
      ...dynamicError,
      fix: "Set `run` in `defineSandboxTask()` to a function, such as `run: async (payload) => { ... }`.",
    },
    SANDBOX_TASK_C0011: {
      ...dynamicError,
      fix: "Pass one options object to `defineSandboxTask()`, such as `defineSandboxTask({ run })`.",
    },
    SANDBOX_TASK_C0012: {
      ...dynamicError,
      fix: "Use only the `run`, `timeout`, `env`, `transfer`, and `project` options in `defineSandboxTask()`. Remove the other keys that the message lists.",
    },
    SANDBOX_TASK_C0013: {
      ...dynamicError,
      fix: "Install TypeScript in the app, for example with `pnpm add -D typescript`.",
    },
    SANDBOX_TASK_C0014: {
      ...dynamicError,
      fix: "Rename `handler` to `run`: `defineSandboxTask({ run })`.",
    },
    SANDBOX_TASK_R0052: { ...dynamicError, fix: "Pass the Sandbox Task name to `useSandboxTask()`, for example `useSandboxTask(\"release-notes\")`." },
    SANDBOX_TASK_R0053: { ...dynamicError, fix: "Use the name of a Definition in `server/sandbox-tasks/` or of a `*.sandbox-task.ts` file. If the message says that Sandbox Tasks are not enabled, set `sandbox: { tasks: true }` in the ViteHub config." },
    SANDBOX_TASK_R0054: { ...dynamicError, fix: "Build the app again, so that ViteHub writes a valid bundle for the Sandbox Task that the message names." },
    SANDBOX_TASK_R0055: { ...dynamicError, fix: "Replace the symbolic link that the message names with a real file, or move its target inside the project." },
    SANDBOX_TASK_R0056: { ...dynamicError, fix: "Make the `package.json` that the message names valid JSON. `error.cause` shows the parse error." },
    SANDBOX_TASK_R0057: { ...dynamicError, fix: "Set `vitehub` in the `package.json` that the message names to an object, for example `\"vitehub\": { \"sandboxTask\": { \"timeout\": \"30s\" } }`." },
    SANDBOX_TASK_R0058: { ...dynamicError, fix: "Set `vitehub.sandboxTask` in the `package.json` that the message names to an object, for example `{ \"timeout\": \"30s\" }`." },
    SANDBOX_TASK_R0059: { ...dynamicError, fix: "Remove the keys that the message names from `vitehub.sandboxTask` in `package.json`. It supports only `timeout`." },
    SANDBOX_TASK_R0060: { ...dynamicError, fix: "Set `vitehub.sandboxTask.timeout` in `package.json` to a Duration such as `\"30s\"` or `\"5m\"` that is longer than 0 and no longer than 2147483647 milliseconds." },
    SANDBOX_TASK_R0061: { ...dynamicError, fix: "Add the package that the message names to the pnpm Workspace, or remove the `workspace:` dependency on it." },
    SANDBOX_TASK_R0062: { ...dynamicError, fix: "Move the Sandbox Task Definition file inside the project, or replace the symbolic link to it with the real file." },
    SANDBOX_TASK_R0063: { ...dynamicError, fix: "Add a `package.json` to the directory of the Definition file, or to a parent directory inside the project root that the message names." },
    SANDBOX_TASK_R0064: { ...dynamicError, fix: "Move the pnpm patch file that the message names inside the install root, and update `patchedDependencies` in `package.json`." },
    SANDBOX_TASK_R0065: { ...dynamicError, fix: "Move the pnpm patch file that the message names inside the install root, and update `patchedDependencies` in `pnpm-workspace.yaml`." },
    SANDBOX_TASK_R0066: { ...dynamicError, fix: "Write the file before you read it, or check it with `exists()` first." },
    SANDBOX_TASK_R0067: { ...dynamicError, fix: "Keep each file of the Sandbox project inside the project directory. Remove the absolute path or the `..` segments from the path that the message names." },
    SANDBOX_TASK_R0068: { ...dynamicError, fix: "Set the Sandbox driver to `\"cloudflare\"` or `\"vercel\"`, in `vitehub({ sandbox: { tasks: { driver } } })`, `hubSandboxTask({ driver })`, or the `SANDBOX_PROVIDER` env variable." },
    SANDBOX_TASK_R0069: { ...dynamicError, fix: "Remove the options that the message names from `defineSandboxTask()`. A Definition supports only `run`, `timeout`, `env`, `transfer`, and `project`." },
    SANDBOX_TASK_R0070: { ...dynamicError, fix: "Set `timeout` of `defineSandboxTask()` to a Duration such as `\"30s\"` or `\"5m\"` that is longer than 0 and no longer than 2147483647 milliseconds." },
    SANDBOX_TASK_R0071: { ...dynamicError, fix: "Add the Sandbox Durable Object binding to the Worker, or set `binding` in `vitehub({ sandbox: { tasks: { binding } } })` or `hubSandboxTask()` to its name. To run locally, build, then run `npx wrangler dev --config .output/server/wrangler.json`." },
    SANDBOX_TASK_R0072: { ...dynamicError, fix: "Pass an options object to the function that the message names, for example `defineSandboxTask({ run })`." },
    SANDBOX_TASK_R0073: { ...dynamicError, fix: "Set `project` of `defineSandboxTask()` to `true` or `false`, or remove it." },
    SANDBOX_TASK_R0074: { ...dynamicError, fix: "Restart the dev server or build again, so that ViteHub generates the Sandbox Task Definition again. Check that its file still exists." },
    SANDBOX_TASK_R0075: { ...dynamicError, fix: "Restart the dev server or build again, so that ViteHub generates the Sandbox Task Definition again. Check that its file still exists." },
    SANDBOX_TASK_R0076: { ...dynamicError, fix: "Use the Sandbox driver that the build selected, or build again with `driver` in `vitehub({ sandbox: { tasks: { driver } } })` or `hubSandboxTask()` set to the driver that you need." },
    // Named errors.
    SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING: {
      why: "[vitehub] Sandbox Tasks run in Cloudflare Containers here, but the Sandbox Durable Object has no Container.",
      fix: "Deploy the `containers` entry that the cloudflare preset writes to `.output/server/wrangler.json`. `wrangler dev --enable-containers=false` starts the Worker without Containers, so Sandbox Tasks fail with this code there. Check `error.code` to show that Sandbox is not available on this host.",
    },
    SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED: {
      why: ({ detail }: { detail: string }) => `[vitehub] Sandbox Tasks run in Cloudflare Containers here, but the Container failed to start: ${detail}`,
      data: ({ detail }: { detail: string }) => ({ detail }),
      fix: "Read the Container logs. In `wrangler dev`, Containers need a rootful Docker daemon: rootless Docker cannot bind the Container egress proxy. Use rootful Docker, or run `wrangler dev --enable-containers=false`. In production, check the Container image build and the Containers page of the Cloudflare dashboard.",
    },
    SANDBOX_TASK_CLOUDFLARE_INSTANCE_TYPE_TOO_SMALL: {
      why: ({ className, instanceType, size }: { className: string, instanceType: string, size: string }) => `[vitehub] The Cloudflare containers entry of class ${className} sets the instance type ${instanceType}, which is smaller than the Sandbox Task size (${size}).`,
      fix: "Remove `instance_type` from your `containers` entry so that ViteHub writes the size from `cpu` and `memory`, or set a larger `instance_type`, or lower `cpu` and `memory`. ViteHub never changes an instance type that you wrote.",
    },
    SANDBOX_TASK_CLOUDFLARE_MAX_INSTANCES_CONFLICT: {
      why: ({ className, configured, requested }: { className: string, configured: number, requested: number }) => `[vitehub] The Cloudflare containers entry of class ${className} sets max_instances ${configured}, but the Sandbox Task option maxInstances is ${requested}.`,
      fix: "Set the instance limit in one place: remove `maxInstances` from the Sandbox Task options, or remove `max_instances` from your `containers` entry.",
    },
    SANDBOX_TASK_CONTAINER_NETWORK_POLICY: {
      why: "The container Sandbox takes `networkPolicy` as `\"allow-all\"`, `\"deny-all\"`, or `{ allow: hostnames }`. It cannot apply `subnets` or a transform map.",
      fix: "Use `{ allow: [\"api.example.com\"] }` in `vite dev`, or set `remote: true` to keep the Vercel policy on Vercel Sandbox.",
    },
    SANDBOX_TASK_DOCKER_UNAVAILABLE: {
      why: ({ detail }: { detail: string }) => `[vitehub] Sandbox Tasks run in Docker containers here, but the Docker CLI cannot reach a daemon: ${detail}`,
      fix: "Start Docker Engine or Docker Desktop, and check that `docker version` works for the user of the ViteHub process. In a Docker deploy, mount the daemon socket with `-v /var/run/docker.sock:/var/run/docker.sock --group-add $(stat -c %g /var/run/docker.sock)`, or set `DOCKER_HOST` to a remote daemon over TLS (`tcp://host:2376` with `DOCKER_TLS_VERIFY=1` and `DOCKER_CERT_PATH`). Or set `sandbox: { tasks: { driver: \"vercel\" } }` to use Vercel Sandbox. In `vite dev` only, `unsafeHostProcess: true` runs trusted tasks on this machine without isolation.",
    },
    SANDBOX_TASK_LOCAL_NETWORK_POLICY: {
      why: "`unsafeHostProcess: true` runs Sandbox Tasks on this machine and cannot enforce the configured `networkPolicy`.",
      fix: "Remove `unsafeHostProcess` so that `vite dev` uses a Docker container, or set `remote: true` to keep the policy on the host's Sandbox.",
    },
    SANDBOX_TASK_LOCAL_NITRO_RUNNER: {
      why: "Local Sandbox Tasks cannot start Node processes in Nitro's `miniflare` dev runner.",
      fix: "Set `nitro.devServer.runner` to `node-worker`. To test Cloudflare Containers instead, build and run `npx wrangler dev --config .output/server/wrangler.json` with Docker.",
    },
    SANDBOX_TASK_LOCAL_WINDOWS: {
      why: "`unsafeHostProcess: true` requires a POSIX shell and does not run on native Windows.",
      fix: "Remove `unsafeHostProcess` so that `vite dev` uses a Docker container, run the dev server in WSL, or set `remote: true` to use the host's Sandbox.",
    },
    SANDBOX_TASK_OUTPUT_LISTENER_FAILED: {
      why: "[vitehub] Sandbox Task output delivery failed. The `onOutput` callback threw, or an output stream of the command failed, so ViteHub stopped the command.",
      fix: "Read `error.cause`. Catch errors inside the `onOutput` callback of `useSandboxTask(name).run()` if a failed line must not stop the run.",
    },
    SANDBOX_TASK_PREPARATION_TIMEOUT: {
      why: ({ timeout }: { timeout: number }) => `[vitehub] The Sandbox did not install the packages of the Sandbox Task within ${timeout / 60_000} minutes. The package install does not count against the task \`timeout\`.`,
      data: ({ timeout }: { timeout: number }) => ({ timeout }),
      fix: "Check that the Sandbox can reach the npm registry, and that the install works in a clean copy of the package with the lockfile. Remove dependencies that the task does not need, or set `project: false` in `defineSandboxTask()` so that ViteHub bundles the task and installs nothing.",
    },
    SANDBOX_TASK_RENAMED_PROVIDER_KEY: {
      why: ({ value }: { value: string }) => `\`sandbox.tasks.provider\` is ${value}. ViteHub renamed this key to \`driver\`, and it does not read \`provider\`, so the Sandbox Task would not use the driver you chose.`,
      fix: ({ value }: { value: string }) => `Set \`sandbox: { tasks: { driver: ${value} } }\`.`,
    },
    SANDBOX_TASK_RUN_OPTIONS_VALIDATION: {
      why: "A Sandbox Task cannot restore a snapshot and reuse a named Sandbox in the same run.",
      fix: "Pass either `sandboxId` to reuse a named Sandbox or `snapshot` to start a new one.",
    },
    SANDBOX_TASK_SIZE_INVALID: {
      why: ({ key, value }: { key: string, value: string }) => `[vitehub] Sandbox Task option ${key} must be a positive number${key === 'maxInstances' ? ' and a whole number' : ''}. Received ${value}.`,
      fix: "Set `cpu` to a number of vCPUs, such as `2` or `0.5`, `memory` to a number of MiB, such as `4096`, and `maxInstances` to a whole number, such as `20`.",
    },
    SANDBOX_TASK_SIZE_TOO_LARGE: {
      why: ({ max, provider, size }: { max: string, provider: string, size: string }) => `[vitehub] ${provider} has no Sandbox size for ${size}. The largest size is ${max}.`,
      fix: "Lower `cpu` or `memory` in the Sandbox Task options. On Cloudflare the largest Container has 4 vCPU and 12288 MiB memory. On Vercel the largest Sandbox has 32 vCPU and 65536 MiB memory, and your plan can allow fewer.",
    },
    SANDBOX_TASK_TRANSFER_INVALID: {
      why: ({ problem }: { problem: string }) => `[vitehub] The \`transfer\` option of the Sandbox Task Definition ${problem}.`,
      fix: "Set `transfer` in `defineSandboxTask()` or `vitehub.sandboxTask.transfer` in `package.json` to an object that uses only `maxInputBytes`, `maxOutputBytes`, `maxDepth`, `maxSidecars`, and `maxSidecarBytes`. Set each one to a whole number from 1 to 1073741824, or remove it.",
    },
    SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING: {
      why: "Sandbox Tasks use Vercel Sandbox, but neither static credentials nor a Vercel OIDC token could be resolved.",
      fix: "Outside Vercel, run `npx vercel link` and `npx vercel env pull` in the app and load `.env.local` into the server env so the server reads `VERCEL_OIDC_TOKEN`. You can also set `VERCEL_OIDC_TOKEN_FILE` to a readable token file. On Vercel, turn on OIDC Federation in the project settings. For static credentials, set `token`, `teamId`, and `projectId` in `sandbox.tasks`, or set `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, and `VERCEL_PROJECT_ID` (or their `VITE_SANDBOX_*` equivalents).",
    },
    SANDBOX_TASK_VERCEL_CREDENTIALS_NOT_AT_BUILD: {
      why: "Sandbox Tasks use Vercel Sandbox, but this build found no credentials in the `sandbox.tasks` options or the env. On Vercel, the deployment supplies an OIDC token. Outside Vercel, a run without credentials fails with `SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING`.",
      fix: "To run this build outside Vercel, such as with `vite preview`, run `npx vercel link` and `npx vercel env pull` in the app and load `.env.local` into the server env. Or set `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, and `VERCEL_PROJECT_ID` where the server runs. On Vercel you need nothing more.",
    },
    SANDBOX_TASK_VERCEL_TIMEOUT_LIMIT: {
      why: ({ limit, timeout }: { limit: string; timeout: number }) => `Vercel rejected the Sandbox session timeout of ${timeout}ms: ${limit}.`,
      fix: "Set a lower Sandbox Task `timeout`. Vercel allows up to 45 minutes on Hobby and 24 hours on Pro. The Vercel session needs the task timeout plus 30 seconds. When the task installs packages, ViteHub also asks for up to 5 more minutes if the plan allows it.",
    },
  },
})
