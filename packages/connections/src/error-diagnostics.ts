import { shellArgument } from "@vite-hub/internal/shell-quote"
import { defineErrors, type ErrorCatalog } from "@vite-hub/runtime"

const connect = (connection: string): string => `Run \`vitehub connections connect ${shellArgument(connection)}\`.`

const definitionOf = (connection: string): string => {
  const separator = connection.lastIndexOf(":")
  return separator > 0 ? connection.slice(0, separator) : connection
}

const docs = "https://vitehub.dev/docs/connections/diagnostics"

const codes = {
  CONNECTIONS_CHATGPT_TRANSFER: {
    why: "The ChatGPT credential file is invalid, or the destination already has another active grant.",
    fix: "Export a fresh credential file from the source and import it into a disconnected ChatGPT Connection for the same account. Keep the file private.",
  },
  CONNECTIONS_CHATGPT_CLIENT: {
    why: "ChatGPT plan grants can be used only through the ChatGPT Agent gateway.",
    fix: "Set driver.gateway to chatgpt({ connection }) from vite-hub/gateways. Do not call useConnection().fetch() for this grant.",
  },
  CONNECTIONS_CHATGPT_IDENTITY: {
    why: "The ChatGPT ID token did not pass identity validation. The new credentials were not accepted.",
    fix: "Start a fresh sign-in with `vitehub connections connect <name>`.",
  },
  CONNECTIONS_CHATGPT_REGISTRATION: {
    why: "The ChatGPT callback did not match the pending client registration.",
    fix: "Start a fresh sign-in. Keep the issued client ID with its original ChatGPT account.",
  },
  CONNECTIONS_CHATGPT_LOOPBACK: {
    why: "ChatGPT plan usage requires an HTTP callback on 127.0.0.1. Website redirects grant identity only.",
    fix: "Run `vitehub connections connect <name>` on the computer with your browser. Transfer the credentials to a VM after local sign-in.",
  },
  CONNECTIONS_CHATGPT_PERMISSION: {
    why: "The ChatGPT grant does not include permission to use the plan.",
    fix: "Run `vitehub connections connect <name>` and allow ChatGPT plan usage. ViteHub does not switch to an API key.",
  },
  // Runtime errors.
  CONNECTIONS_APPROVAL_REQUIRED: {
    data: ({ approval }: { approval: string }): { approval: string } => ({ approval }),
    why: ({ action, approval, connection }: { action: string, approval: string, connection: string }): string => `Approval is required for ${action} on Connection "${connection}". Request: ${approval}.`,
    fix: ({ approval, connection }: { approval: string, connection: string }): string => `Ask a manager of Connection "${connection}" to run \`vitehub connections approvals approve ${approval}\`. ViteHub then runs the call.`,
  },
  CONNECTIONS_DENIED: {
    why: ({ action, actor, connection, immediate, owner, waiting }: { action: string, actor: string, connection: string, immediate?: boolean, owner?: boolean, waiting?: number }): string => waiting
      ? owner ? `This owner already has ${waiting} requests that wait for approval. ViteHub did not store the request for ${action}.` : `Actor "${actor}" already has ${waiting} requests that wait for approval on Connection "${connection}". ViteHub did not store the request for ${action}.`
      : immediate ? `Connection "${connection}" requires immediate access for ${action}. Set approve: false on the actor's access rule.`
      : `Actor "${actor}" may not call ${action} on Connection "${connection}".`,
    fix: ({ actor, connection, immediate, waiting }: { actor: string, connection: string, immediate?: boolean, waiting?: number }): string => waiting
      ? "Run `vitehub connections approvals` to list the requests. Approve or deny some of them, then try the call again."
      : immediate ? `In the \`access\` rule of "${actor}" in the Connection Definition "${definitionOf(connection)}", set \`approve: false\`. If the rule has \`write: "approve"\`, also change it to \`write: true\` or a list of allowed actions.`
      : `Allow this action for "${actor}" in the \`access\` rules of the Connection Definition "${definitionOf(connection)}".`,
  },
  CONNECTIONS_INVALID_INPUT: {
    why: ({ method, parameter }: { method?: string, parameter?: string }): string => method && parameter
      ? `Method "${method}" requires "${parameter}".`
      : "Connection fetch accepts only a string body.",
    fix: "Pass the required parameters, and send a `fetch()` body as a string, for example `JSON.stringify(body)`.",
  },
  CONNECTIONS_INVALID_URL_CREDENTIALS: {
    why: "Connection URLs cannot contain credentials.",
    fix: "Remove the username and password from the URL. Configure authentication on the Connection provider.",
  },
  CONNECTIONS_NEEDS_RECONNECT: {
    why: ({ apiKey, connection, message, problem }: { apiKey?: boolean, connection: string, message?: string, problem?: "address" | "approval" | "mutation" | "refresh-token" | "rejected" | "unauthorized" }): string => {
      if (apiKey) return `The key of Connection "${connection}" must be set again.`
      if (problem === "unauthorized") return `The provider rejected a new access token of Connection "${connection}" with 401${message ? `: ${message}` : ""}. The grant behind the token is no longer valid. ${connect(connection)}`
      if (problem === "approval") return `Connection "${connection}" must be connected again before requesting approval.`
      if (problem === "mutation") return `Connection "${connection}" has an unconfirmed token mutation. Confirm the provider outcome and repair its mutation lease before connecting again.`
      if (problem === "address") return `The address of Connection "${connection}" changed after it was connected. ${connect(connection)}`
      if (problem === "refresh-token") return `Connection "${connection}" has no refresh token. Connect it again.`
      return `Connection "${connection}" must be connected again. ${connect(connection)}`
    },
    fix: ({ apiKey, connection, problem }: { apiKey?: boolean, connection: string, message?: string, problem?: "address" | "approval" | "mutation" | "refresh-token" | "rejected" | "unauthorized" }): string => {
      if (problem === "mutation") return `Check at the provider if the last token change of Connection "${connection}" completed. Then remove the mutation lease of "${connection}" from the Connections store, for example its row in \`vitehub_connection_refresh_leases\`. Then run \`vitehub connections connect ${shellArgument(connection)}\`.`
      if (apiKey) return `Run \`vitehub connections set-key ${shellArgument(connection)}\` to replace the key.`
      return `Run \`vitehub connections connect ${shellArgument(connection)}\`, and follow the setup notes of the Connection, if it has them.`
    },
  },
  CONNECTIONS_NOT_CONNECTED: {
    why: ({ apiKey, connection }: { apiKey?: boolean, connection: string }): string => {
      if (apiKey) return `Connection "${connection}" has no key, such as an API key or an app password. Set it with \`vitehub connections set-key ${shellArgument(connection)}\`.`
      return `Connection "${connection}" is not connected. ${connect(connection)}`
    },
    fix: ({ apiKey, connection }: { apiKey?: boolean, connection: string }): string => {
      if (apiKey) return `Run \`vitehub connections set-key ${shellArgument(connection)}\`.`
      return `Run \`vitehub connections connect ${shellArgument(connection)}\`, and follow the setup notes of the Connection, if it has them.`
    },
  },
  CONNECTIONS_OIDC_EXCHANGE_FAILED: {
    why: ({ message }: { message: string }): string => message,
    fix: "Check that the AWS role, the Google Workload Identity provider, or the Microsoft Entra app registration trusts the OIDC issuer of the host, and that it allows this project and environment. The message names the host and the HTTP status.",
  },
  CONNECTIONS_ORIGIN_NOT_ALLOWED: {
    why: ({ connection, origin }: { connection: string, origin: string }): string => `Connection "${connection}" does not send its token to ${origin}.`,
    fix: "Add the origin to the provider `origins`, or call a URL of a configured API catalog. ViteHub did not send the credential.",
  },
  CONNECTIONS_PROVIDER_FAILED: {
    why: ({ action, message, problem, provider, status }: { action?: string, message?: string, problem?: "discovery" | "invalid-json" | "no-token" | "redirect" | "registration" | "revocation-address" | "session" | "size" | "token-request" | "tool" | "verify", provider?: string, status?: number }): string => {
      if (problem === "discovery") return `ViteHub found no ${message} for Connection "${provider}". Check its \`mcp\` URL, or set \`authorizationEndpoint\`, \`tokenEndpoint\`, and \`clientId\`.`
      if (problem === "registration") return `The authorization server of Connection "${provider}" did not register a client${status === undefined ? "" : ` (${status})`}.`
      if (problem === "revocation-address") return "The Connection address changed. ViteHub deleted the local credential but did not revoke the grant at the original provider."
      if (problem === "session") return "The MCP server did not start a new session for the approved call. ViteHub did not send the call."
      if (problem === "size") return "The MCP response exceeded 8 MiB."
      if (problem === "invalid-json") return "Provider returned invalid JSON."
      if (problem === "redirect") return `The provider answered with a redirect${status ? ` (${status})` : ""}. ViteHub does not follow redirects of token, revocation, and model requests.`
      if (problem === "no-token") return `Provider "${provider}" returned no access token.`
      if (problem === "token-request") return `Provider "${provider}" rejected the token request${status === undefined ? "" : ` with ${status}`}${message ? ` (${message})` : ""}.`
      if (problem === "verify") return `Provider "${provider}" could not verify the key.`
      if (problem === "tool") return `MCP tool ${action} reported an error.`
      return `Provider rejected ${action} with ${status}${message ? `: ${message}` : "."}`
    },
    fix: ({ problem }: { problem?: string }): string => problem === "revocation-address"
      ? "Revoke the grant at the original provider."
      : "Check the provider status and the account permissions, and use provider endpoint URLs that do not redirect. Then try again.",
  },
  CONNECTIONS_UNAVAILABLE: {
    why: ({ connection }: { connection: string }): string => `Connection "${connection}" has a token mutation in progress. Try again.`,
    fix: "Try the call again after a short wait. Another request refreshes the token now.",
  },

  // Approval errors.
  CONNECTIONS_EXECUTION_UNKNOWN: {
    why: ({ approval }: { approval?: string }): string => !approval ? "The provider may have completed this write." : `The provider may have completed this write. Check the provider before requesting another approval. Approval: ${approval}.`,
    fix: "Check the provider for the result before you send the call again.",
  },
  CONNECTIONS_INVALID_APPROVAL: {
    why: ({ problem }: { problem: "lease-lost" | "previous-grant" | "tool" | "unsealed" }): string => {
      if (problem === "tool") return "The tool approval expired or its definition changed."
      if (problem === "unsealed") return "The stored request is not sealed. A release before 0.19 wrote it, or something else changed it."
      if (problem === "lease-lost") return "Approval execution lease was lost."
      return "Approval belongs to a previous Connection grant."
    },
    fix: ({ problem }: { problem: string }): string => problem === "unsealed"
      ? "Deny the request, then request the action again."
      : "Request the action again, so that ViteHub creates a new approval for the current grant.",
  },
  CONNECTIONS_KEY_REJECTED: {
    why: ({ actual, expected, provider }: { actual?: string, expected?: string, provider: string }): string => expected
      ? `The key signed in to ${provider} as @${actual}, but the Connection allows only @${expected}. ViteHub did not store it.`
      : `Provider "${provider}" rejected the key.`,
    fix: ({ expected }: { actual?: string, expected?: string, provider: string }): string => expected
      ? `Set an app password of @${expected}, or change \`handle\` in the Connection Definition.`
      : "Check the key in the provider dashboard, then set it again.",
  },

  // Config errors.
  CONNECTIONS_FEDERATED_BINDING_MISSING: {
    why: ({ binding }: { binding: string }): string => `The Worker env has no \`${binding}\` binding.`,
    fix: "Add a `federated_credentials` binding, or an `oidc_tokens` binding for `azure()`, with the name that the provider's `binding` option gives to the Wrangler config, then deploy. A Preview needs its own entry under `previews`. The binding has no local signer: test the Connection in a Preview or a deployed Worker.",
  },
  CONNECTIONS_INVALID_ACTOR: {
    why: ({ problem }: { problem: "access" | "agent" | "id" | "missing" }): string => {
      if (problem === "missing") return "This Connections runtime method records who made the decision, so it requires `actor`. It has no default."
      if (problem === "access") return "Connection `access` must be the Env access context of an Agent, without `actor`."
      if (problem === "agent") return "Agent actors come from the Agent runtime. Use the Connection capabilities of the Agent."
      return "Connection actor IDs must contain 1 to 512 characters and no control characters."
    },
    fix: "Pass `actor` as `user:<id>` or `service:<id>` from server code. Agents get their actor from the Agent runtime.",
  },
  CONNECTIONS_INVALID_CONFIG: {
    why: ({ name, problem }: { name?: string, problem: "activity-retention" | "database" | "legacy-activity-retention" | "owner" | "path" | "segment" | "slash" | "type" }): string => {
      if (problem === "owner") return "The Connection store owner must be a nonblank string of up to 512 characters with no control characters."
      if (problem === "database") return `connections.database must be a Database name, such as "users". Got ${JSON.stringify(name)}.`
      if (problem === "activity-retention") return `Connections activityRetention.${name} must be positive, or set activityRetention to false to keep all activity.`
      if (problem === "legacy-activity-retention") return "Connections activityRetention.maxAgeMs has been renamed to activityRetention.maxAge."
      if (problem === "type") return "Connections basePath must be a string."
      if (problem === "slash") return "Connections basePath must start with `/`."
      if (problem === "path") return "Connections basePath must be a pathname without a query or fragment."
      return "Connections basePath must include a route segment."
    },
    fix: ({ maxAgeMs, problem }: { maxAgeMs?: unknown, problem: "activity-retention" | "database" | "legacy-activity-retention" | "owner" | "path" | "segment" | "slash" | "type" }): string => {
      if (problem === "owner") return "Pass a stable owner ID from the authenticated session. Omit `owner` for a single-owner app."
      if (problem === "database") return "Set `connections.database` to the name of a Database that the app defines, such as `\"default\"`."
      if (problem === "activity-retention") return "Set `maxAge` of `activityRetention` to a Duration and `maxRecords` to a positive integer, such as `activityRetention: { maxAge: \"14d\", maxRecords: 10_000 }`, or set `activityRetention: false` to keep all activity."
      if (problem === "legacy-activity-retention") {
        if (typeof maxAgeMs !== "number" || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) return "Replace `maxAgeMs` with `maxAge` and set it to a positive Duration string."
        const day = 86_400_000
        const duration = maxAgeMs % day === 0 ? `${maxAgeMs / day}d` : `${maxAgeMs}ms`
        return `Replace \`maxAgeMs\` with \`maxAge: "${duration}"\` in \`activityRetention\`.`
      }
      return "Set `basePath` to a pathname with a route segment and no query or fragment, such as `\"/_vitehub/connections\"`."
    },
  },
  CONNECTIONS_INVALID_DEFINITION: {
    why: ({ bucket, connection, problem, provider, variable }: { bucket?: string, connection?: string, problem: "client-id" | "definition" | "instance" | "not-configured" | "registration" | "request-bucket" | "revocation" | "verify-result", provider?: string, variable?: string }): string => {
      if (problem === "not-configured") return `Provider "${provider}" is not configured: \`${variable}\` has no value. Set it in Server Env, or pass the value to \`${provider}()\`.`
      if (problem === "request-bucket") return `Connections that share request bucket "${bucket}" use different rate intervals.`
      if (problem === "client-id") return `Provider "${provider}" has no client id.`
      if (problem === "instance") return `The Connection Definition of instance "${connection}" is invalid.`
      if (problem === "registration") return `The authorization server of Connection "${connection}" does not offer client registration. Set the provider \`clientId\`.`
      if (problem === "revocation") return `Provider "${provider}" does not support token revocation.`
      if (problem === "verify-result") return `The verify check of provider "${provider}" must return a boolean or { account }.`
      return "The Connection Definition is invalid."
    },
    fix: "Default export `defineConnection({ provider, access })` from the file. An OAuth provider needs `clientId`, or an `mcp` endpoint whose authorization server registers clients; `verify` returns `true`, `false`, or `{ account }`. Connections with the same `requests.bucket` need the same `requests.rate`.",
  },
  CONNECTIONS_INVALID_NAME: {
    why: ({ file, name, problem }: { file?: string, name?: string, problem: "length" | "use-connection" | "whitespace" }): string => {
      if (file && problem === "whitespace") return `Connection name "${name}" from "${file}" starts or ends with whitespace.`
      if (file) return `Connection name "${name}" from "${file}" exceeds 501 characters, so its Env keys do not fit the 512-character limit.`
      if (problem === "whitespace") return "Connection names cannot start or end with whitespace."
      if (problem === "use-connection") return "`useConnection()` requires a Connection name of at most 501 characters."
      return "Connection names must not exceed 501 characters so their Env keys fit the 512-character limit."
    },
    fix: ({ file }: { file?: string }): string => file
      ? `Rename "${file}" to a name of 1 to 501 characters without leading or trailing whitespace.`
      : "Use the file name of the Connection Definition, for example `useConnection('github')`.",
  },
  CONNECTIONS_INVALID_PROVIDER: {
    why: ({ connection, origin, problem }: { connection?: string, origin?: string, problem?: "aws" | "azure" | "bluesky" | "chatgpt" | "fallback-key" | "google-cloud" }): string => {
      if (problem === "aws") return "aws() requires exact HTTPS or loopback `origins` without a path, and either `binding` for Cloudflare, or `region` and `roleArn` for Vercel."
      if (problem === "azure") return "azure() requires exact HTTPS or loopback `origins` without a path, and `tenantId`, `clientId`, and `scope`."
      if (problem === "google-cloud") return "googleCloud() requires exact HTTPS or loopback `origins` without a path, and either `binding` for Cloudflare, or `workloadIdentityProvider` for Vercel. `serviceAccount` and `scopes` do not apply to a binding."
      if (problem === "bluesky") return "bluesky() requires a `handle` and a `service` origin that uses HTTPS, or HTTP for a loopback host, without a path."
      if (problem === "chatgpt") return "chatgpt() requires a non-empty appName and appVersion without control characters."
      if (problem === "fallback-key") return `The fallback key of Connection "${connection}" must contain 1 to 8192 visible ASCII characters.`
      if (origin) return `The API key provider origin ${origin} contains a wildcard. ViteHub sends the key only to exact origins.`
      return "The API key provider needs a token header name, a token scheme, and HTTPS or loopback origins without a path."
    },
    fix: "List each origin that may receive the key, for example `origins: ['https://api.example.com']`.",
  },
  CONNECTIONS_INVALID_STORED_DATA: {
    why: ({ connection, problem }: { connection?: string, problem: "data" | "pagination" | "pagination-end" | "scopes" | "token" }): string => {
      if (problem === "token") return `Stored token for Connection "${connection}" is invalid.`
      if (problem === "pagination-end") return "Connections approval pagination did not terminate."
      if (problem === "scopes") return "Stored Connection scopes are invalid."
      if (problem === "pagination") return "Connections approval pagination did not advance."
      return "Stored Connection data is invalid."
    },
    fix: "Reconnect the Connection. If the error stays, check that one app version writes the Connections tables.",
  },
  CONNECTIONS_NOT_CONFIGURED: {
    why: ({ missing }: { missing: "atomic-batch" | "bridge-revision" | "chatgpt-runtime" | "database" | "invalid-key" | "key" | "leases" | "removal" | "revisions" | "rotation" }): string => {
      if (missing === "atomic-batch") return "The Connection store must remove saved data in one atomic batch."
      if (missing === "chatgpt-runtime") return "This Connections runtime does not support ChatGPT plan usage or credential transfer."
      if (missing === "bridge-revision") return "Connection revocation requires the Env Bridge to provide the leased token revision."
      if (missing === "key") return "Connections have no encryption key in `VITEHUB_CONNECTIONS_KEY` or `VITEHUB_CONNECTIONS_KEYS`."
      if (missing === "invalid-key") return "An entry in `VITEHUB_CONNECTIONS_KEY` or `VITEHUB_CONNECTIONS_KEYS` does not decode to 32 bytes."
      if (missing === "database") return "Connections have no Database."
      if (missing === "removal") return "The Connection store cannot remove saved connections."
      if (missing === "rotation") return "The Connection store cannot re-encrypt stored tokens."
      if (missing === "leases") return "The Connection store must provide atomic token mutation leases."
      return "The Connection secret store must return token revisions."
    },
    fix: ({ missing }: { missing: string }): string => {
      if (missing === "key") return "Add `VITEHUB_CONNECTIONS_KEY=<key>` to `.env` (create the key with `openssl rand -base64 32`) and restart the server. On a host, set it as a secret."
      if (missing === "invalid-key") return "Correct the invalid entry in the configured variable. Each key must encode 32 bytes as base64 or hex. Keep the keys that decrypt stored tokens, then restart the server."
      if (missing === "database") return "Build the app with `vitehub()` or `vite-hub/nuxt`, which turn on `database` for Connections, or call `setConnectionsRuntimeConfig({ definitions, store })` with a custom store."
      return "Use the default Database-backed Connections runtime, or call `setConnectionsRuntimeConfig({ definitions, store })` with a store that supports the operation."
    },
  },
  CONNECTIONS_NOT_FOUND: {
    why: ({ connection }: { connection: string }): string => `No Connection Definition was discovered for "${connection}".`,
    fix: "Add `server/connections/<name>.ts` with a default `defineConnection()` export, or use the name of a discovered Connection.",
  },
  CONNECTIONS_OIDC_TOKEN_MISSING: {
    why: "The Connection exchanges the Vercel OIDC token, and this request has none.",
    fix: "Run the app on Vercel with OIDC Federation, which gives each Function an OIDC token. A local process has no token: run `vercel env pull` to get `VERCEL_OIDC_TOKEN`, or use another provider in development.",
  },
  CONNECTIONS_UNKNOWN_ACTION: {
    why: ({ action, connection }: { action: string, connection?: string }): string => connection
      ? `Connection "${connection}" does not expose ${action}.`
      : `Unknown method "${action}".`,
    fix: "Call a method of the API catalog of the provider, or select the API in the Connection Definition.",
  },

  // Management route errors.
  CONNECTIONS_AUTH_REQUIRED: {
    why: ({ problem }: { problem: "actor-policy" | "development" | "management-actor" }): string => {
      if (problem === "actor-policy") return "createConnectionsHandler() requires an actor policy."
      if (problem === "management-actor") return "The configured Connections management actor module path is blank."
      return "Connections management requires an actor module outside local development."
    },
    fix: "Pass an actor function to createConnectionsHandler(), or set an actor module.",
  },
  CONNECTIONS_AUTHORIZATION_EXPIRED: {
    why: "The authorization link expired or was already used. Each link works one time, for 10 minutes.",
    fix: "Run `vitehub connections connect <name>` again, and finish the sign-in within 10 minutes.",
  },
  CONNECTIONS_AUTHORIZATION_CANCELLED: {
    why: "The provider did not grant access.",
    fix: "Connect again and approve the access that the Connection asks for.",
  },
  CONNECTIONS_CONTENT_TYPE_REJECTED: {
    why: "Connections management accepts only application/json requests.",
    fix: "Send the request with Content-Type: application/json.",
  },
  CONNECTIONS_FORBIDDEN: {
    why: ({ problem }: { problem?: "authorization-actor" }): string => problem === "authorization-actor"
      ? "Another user started this authorization request. Start the connection again."
      : "The management route found no signed-in manager for this request.",
    fix: "Sign in again. A custom actor function must return user:<id> for an allowed manager.",
  },
  CONNECTIONS_INVALID_REQUEST: {
    why: ({ approval, connection, identity, instances, problem, revokeAt }: { approval?: string, connection?: string, identity?: string, instances?: readonly string[], problem: "api-key-format" | "body" | "federated" | "instances" | "name" | "not-pending" | "oauth-key" | "redirect-uri" | "start", revokeAt?: string }): string => {
      if (problem === "api-key-format") return "An API key must contain 1 to 8192 visible ASCII characters."
      if (problem === "federated") return `The host signs the requests of Connection "${connection}" as ${identity}. ViteHub stores no credential for it, so there is nothing to connect, set, or revoke here. To stop the access: ${revokeAt}`
      if (problem === "instances") return `Connection "${connection}" has instances. Use ${(instances ?? []).map(instance => `"${connection}:${instance}"`).join(", ")}.`
      if (problem === "not-pending") return `Approval "${approval}" is not pending.`
      if (problem === "oauth-key") return `Connection "${connection}" uses OAuth. Connect it with \`vitehub connections connect ${shellArgument(connection ?? "")}\`.`
      if (problem === "redirect-uri") return "The redirect URI must use HTTPS or a loopback address."
      if (problem === "name") return "The Connection name is invalid."
      if (problem === "start") return "Start the connection from this application."
      return "Invalid Connections request."
    },
    fix: "Check the request and the Connection state, then send the request again.",
  },
  CONNECTIONS_METHOD_NOT_ALLOWED: {
    why: ({ method }: { method: string }): string => `Use ${method}.`,
    fix: "Send the request with the method in the Allow header.",
  },
  CONNECTIONS_ORIGIN_REJECTED: {
    why: ({ problem }: { problem: "cross-site" | "origin" }): string => problem === "cross-site"
      ? "The browser marked this request as cross-site."
      : "The browser origin does not match the origin that the server sees.",
    fix: "Behind a TLS-terminating proxy, set vitehub({ publicUrl }) or the VITEHUB_PUBLIC_URL server variable to the public https origin, or make the server trust X-Forwarded-Proto and X-Forwarded-Host. Otherwise, send the request from the app origin.",
  },
  CONNECTIONS_REQUEST_FAILED: {
    why: "The Connections request failed.",
    fix: "Try again. If this continues, read the server logs for this request.",
  },
  CONNECTIONS_STATE_CONFLICT: {
    why: ({ connection, problem, provider }: { connection?: string, problem: "authorization" | "key" | "other-account" | "revocation" | "unknown-account", provider?: string }): string => {
      if (problem === "other-account") return `Connection "${connection}" belongs to another account. Confirm the provider outcome and repair the mutation lease before revoking or connecting again.`
      if (problem === "unknown-account") return `Provider "${provider}" did not identify the account. The existing Connection was quarantined.`
      if (problem === "key") return "The Connection key changed while it was set."
      if (problem === "revocation") return "The Connection token changed during revocation."
      return "The Connection token changed during authorization."
    },
    fix: "Read the Connection status with `vitehub connections list`, then connect, set the key, or revoke again.",
  },
  CONNECTIONS_ROUTE_NOT_FOUND: {
    why: "Not found.",
    fix: "Check the route path and the Vite base.",
  },
  CONNECTIONS_STATE_MISMATCH: {
    why: "The callback has no `state` cookie of this browser, or the cookie does not match.",
    fix: "Start the connection again in this browser. Each authorization link works one time, for 10 minutes.",
  },
  // CLI errors.
  CONNECTIONS_CLI_ARGUMENTS_INVALID: {
    why: ({ problem }: { problem: string }): string => problem,
    fix: "Run `vitehub connections --help` for the commands and their options, and pass the value that the message names.",
  },
  CONNECTIONS_CLI_CALLBACK_FAILED: {
    why: ({ problem }: { problem: string }): string => problem,
    fix: "Run `vitehub connections connect <name>` again, and finish the sign-in in the browser before the link expires.",
  },
  CONNECTIONS_CLI_CREDENTIAL_FILE_INVALID: {
    why: ({ problem }: { problem: string }): string => problem,
    fix: "Pass `--file` a ChatGPT credential file that `vitehub connections export` wrote, of at most 60 KiB, that only your user can read (`chmod 600`).",
  },
  CONNECTIONS_CLI_MANAGEMENT_OFF: {
    why: ({ origin }: { origin: string }): string => `${origin} does not serve the Connections management route. A production build mounts it only when the ViteHub config sets \`connections.management\`.`,
    fix: "Set `connections: { management: true }` in the ViteHub config, then build and deploy again. The route then accepts requests that a Console key signs. To use your own check, set `management: { actor: './server/connections-actor.ts' }` with a session-based actor such as the signed-in admin example at https://vitehub.dev/docs/connections/server-api#management-routes, and pass a manager's session cookie with `--cookie` or `VITEHUB_CONNECTIONS_COOKIE`.",
  },
  CONNECTIONS_CLI_REQUEST_FAILED: {
    why: ({ problem }: { problem: string }): string => problem,
    fix: "Follow the fix of the server error that the message shows, then run the command again.",
  },
  CONNECTIONS_CLI_SERVER_UNREACHABLE: {
    why: ({ problem }: { problem: string }): string => problem,
    fix: "Start the dev server of the app (`nuxt dev` or `vite dev`), or pass `--url <origin>` of an app that uses Connections. A retry helps when the server was restarting.",
  },
  CONNECTIONS_CLI_TRANSPORT_INSECURE: {
    why: ({ problem }: { problem: string }): string => problem,
    fix: "Pass `--url` an HTTPS origin or a loopback host, and send credential files from Linux or macOS, where the file can be owner-only.",
  },
}

export const connectionsErrorDiagnostics: ErrorCatalog<typeof codes> = /*#__PURE__*/ defineErrors({ docs, codes })

/** Repair guidance of a code, for HTTP bodies that do not carry the error object. */
export function connectionsErrorGuidance(code: string): { docs: string, fix?: string } | undefined {
  if (!Object.hasOwn(codes, code)) return undefined
  // SAFETY: `Object.hasOwn` confirms that `code` is a key of the catalog.
  const fix: unknown = codes[code as keyof typeof codes].fix
  return { docs: `${docs}/${code.toLowerCase()}`, ...(typeof fix === "string" ? { fix } : {}) }
}
