# @vite-hub/env

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=public+env&amp;color=blue">
</p>

`@vite-hub/env` declares environment values once, then generates typed public and server-oriented access plus untyped build-time replacements for Vite applications.

Applications install `vite-hub`, which turns Env on and takes its options in `vitehub({ env })`. Install this owner package directly when a library needs Env without the rest of ViteHub.

## Install

```sh
pnpm add vite-hub @vite-hub/env
pnpm add -D vite
```

## Choose an Env section

| Section      | Read when                 | Visible to client code | Use it for                                                      |
| ------------ | ------------------------- | ---------------------- | --------------------------------------------------------------- |
| `env.public` | Build time                | Yes                    | Browser-safe application configuration.                         |
| `env.define` | Build transform           | Yes, where bundled     | Untyped compile-time replacements such as a release identifier. |
| `env.server` | Request or server runtime | By caller convention   | Host-supplied server configuration and source-only credentials. |

## First result

```ts
// vite.config.ts
import { env } from "@vite-hub/env/vite";
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({
    env: {
      public: {
        appName: env({ default: "ViteHub App" }),
      },
    },
  })],
});
```

```ts
// app/env.ts
import { usePublicEnv } from "vite-hub/env";

console.log(usePublicEnv().appName); // ViteHub App
```

Run that file through the application's Vite dev or build pipeline. Env generates the stable `#vitehub/env/public` module and its field-level types; it is not a package import that plain Node resolves outside the configured application.

Add `.vitehub/types/**/*.d.ts` to the application's `tsconfig.json` `include` list when TypeScript should see the generated fields.

## User reference

See the docs for user-facing Env guides and options:

- [Configure Env](https://vitehub.dev/docs/env/configure) (`env.public`, `env.define`, `env.server`, typed helpers `env.boolean()`, `env.number()`, `env.enum()`, `env.list()`, `env.json()`, and `env.schemaFrom()`)
- [Env server API](https://vitehub.dev/docs/env/server-api) (`usePublicEnv()`, `useServerEnv()`, `loadServerEnv()`, `defineEnvProvider()`, `describeServerEnv()`, `inspectServerEnv()`, `isBlockingServerEnvEntry()`, and the `env.inspect` operation)
- [Declare Env once](https://vitehub.dev/docs/env/declare-once) (`defineEnv()` and `vitehub env example`; ViteHub and primitive variables list under `# ViteHub variables`, so do not copy them into `defineEnv()`)
- [Check and push host env](https://vitehub.dev/docs/cli/primitives#check-and-push-host-env) and [Encrypted env files](https://vitehub.dev/docs/cli/primitives#encrypted-env-files)
- [App secret](https://vitehub.dev/docs/env/app-secret) (`deriveSecret()`, `VITEHUB_SECRET`, and `vitehub secret`)
- [Sign and seal values](https://vitehub.dev/docs/env/seal) (`seal()`, `unseal()`, rotation, and [single-use links](https://vitehub.dev/docs/env/seal#single-use-links))
- [Service tokens](https://vitehub.dev/docs/env/service-tokens) (`requireServiceToken()` and `checkServiceToken()`)
- [Verify webhooks](https://vitehub.dev/docs/env/webhooks) (`verifyWebhook()`)
- [Import an environment schema](https://vitehub.dev/docs/env/configure#import-an-environment-schema), the [`env-spec-v1` profile](https://vitehub.dev/docs/env/env-spec), and the [runnable schema lab](./examples/schema-lab/README.md)
- [Env limits and errors](https://vitehub.dev/docs/env/limits-and-errors#structured-errors) (`ViteHubError` codes, `ENV_R####`, and `ENV_B####`)

`signWebhook(body, { provider, secret })` signs an outgoing body and returns the headers to send with it. `provider` is `"github"` (`x-hub-signature-256: sha256=<hex>`) or `"stripe"` (`stripe-signature: t=<unix>,v1=<hex>`). Here `secret` is the secret itself, not a variable name. Send the exact body that you signed, so `verifyWebhook()` and other standard receivers accept it.

## Presets

Presets return ordinary `env.server` declarations. Import them from `@vite-hub/env`.

| Preset | Declares |
| --- | --- |
| `openWorkflowEnv()` | OpenWorkflow namespace, Postgres URL, schema, and worker concurrency. |
| `typesafeEnv({ model? })` | The Server Env of the `typesafe()` AI gateway from `vite-hub/gateways`: Secret `apiKey` (`TYPESAFE_API_KEY`) and `model` (`TYPESAFE_DEFAULT_MODEL`, default `jev-latest`). |

The preset allows a missing API key during Env resolution; Jev reports `GATEWAYS_R0002` when a request needs it. `defineAgent({ driver: { ask } })` uses `typesafe()` when it gets no other gateway, and it reads this group:

```ts fragment
env: {
  server: {
    typesafe: typesafeEnv(),
  },
},
```

## Client and secret boundaries

The Server Env helpers of `@vite-hub/env` are not blocked from client builds. Keep their imports in server-only entry points, and supply credentials through `env.source(...)` without literals or defaults; static values and defaults can be serialized into the generated module. See [Read external Env storage](https://vitehub.dev/docs/env/server-api#read-external-env-storage) and [Production checks](https://vitehub.dev/docs/env/limits-and-errors#production-checks).

## Generated modules

`vitehub({ env })` resolves public/build env, generates the Public Env and Server Env that `usePublicEnv()` and `useServerEnv()` read, and keeps environment declarations close to the app config. `@vite-hub/env/vite` exports `hubEnv()`, the plugin that it adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). Runtime secrets are read from the host environment at request time and are wrapped in `SecretEnv` until explicitly unsealed.

Env writes generated env runtime modules to `.vitehub/env/` and generated env types to `.vitehub/types/env.d.ts`. Add `.vitehub/types/**/*.d.ts` to your `tsconfig.json` include list when TypeScript should see app-specific Public Env and Server Env fields.

A custom host that does not consume Vite plugin aliases composes the generated modules itself, with `hubEnv()` as a Vite plugin:

```ts
import { createEnvImportAliases, createEnvTypeScriptPaths, hubEnv } from "@vite-hub/env/vite";

export default {
  nitro: {
    alias: createEnvImportAliases(),
  },
  typescript: {
    tsConfig: {
      compilerOptions: {
        paths: createEnvTypeScriptPaths({ relativeTo: ".nuxt" }),
      },
    },
  },
  vite: {
    plugins: [hubEnv()],
  },
};
```

To type code without running Vite, such as in a test or a docs check, pass the same `env` options to `createEnvTypes()`. It returns the contents of `.vitehub/types/env.d.ts`:

```ts
import { mkdirSync, writeFileSync } from "node:fs";
import { createEnvTypes, env } from "@vite-hub/env/vite";

mkdirSync(".vitehub/types", { recursive: true });
writeFileSync(".vitehub/types/env.d.ts", createEnvTypes({
  server: { githubToken: env({ secret: true, source: env.source("GITHUB_TOKEN") }) },
}));
```

Public Env and `env.define` values are compiled into client bundles. Never put credentials in either section. The host still owns secret storage and injection; Env owns declarations, resolution, generated accessors, validation, and default redaction.

Read the complete [Env guide](https://vitehub.dev/docs/env), the [host support matrix](https://vitehub.dev/docs/hosts/support-matrix), and the project's [pre-1.0 security policy](https://github.com/vite-hub/vitehub/blob/main/SECURITY.md).

### Managed credentials

See [Env Bridge](https://vitehub.dev/docs/env/bridge) for `createEnvBridge()`, `createDatabaseEnvStore()`, `createEnvAuthenticator()`, permissions, activity, key rotation, and `EnvAccessContext` rules.

Package contracts for contributors:

- An empty variable, such as `PRIMARY_TOKEN=`, counts as missing for every `env.source()` name. It does not shadow a later name, and it does not satisfy a required value or a secret.
- `ENV_REQUIRED_MISSING` is the one code whose message and `details.names` name the variables to set; it never holds a value. Other raw labels, package paths, and provider diagnostics stay behind `cause`, which `toJSON()` omits. Cancellation and existing `ViteHubError` instances pass through unchanged.
- The `env.inspect` operation answers on the signed `POST /_vitehub/rpc` endpoint and needs the `env` Console section (`env:read` is enough).
- `createDatabaseEnvStore()` stores each sealed value as `v2:<keyId>:<iv>:<ciphertext>`, where `keyId` is `sealKeyId()` of the key that sealed it. Reads select the key by id; legacy `<iv>:<ciphertext>` values try the current key, then each previous key. AES-GCM additional data binds each value to its namespace, key, and revision.
- `@vite-hub/env/seal` exports `importSealKey`, `sealWithKey`, `unsealWithKey`, and `sealKeyId` for other owner packages to store sealed values in the same format. For app values sealed with a key derived from `VITEHUB_SECRET`, see [Sign and seal values](https://vitehub.dev/docs/env/seal).
- The Agent integration verifies the exact identity object registered during Agent Definition resolution. A name, a copied identity, or an authenticated Agent token cannot establish Agent runtime authority. The optional Agent peer is used only by this integration; the Env bridge and HTTP authenticator do not load it.
