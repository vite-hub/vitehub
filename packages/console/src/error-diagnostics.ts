import { defineDiagnostics } from "nostics"

/** The reason and the HTTP status of a failure of the MCP client of the Console. */
export interface ConsoleMcpFailure {
  message: string
  status: number
}

export const consoleErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    CONSOLE_CONFLICT: {
      why: ({ message }: ConsoleMcpFailure) => message,
      fix: "Reload the Console, then try again.",
      data: ({ status }: ConsoleMcpFailure) => ({ status }),
    },
    CONSOLE_ENV_KEY_MISSING: {
      fix: "Add the key that sealed the value to VITEHUB_CONSOLE_ENV_KEYS after the current key, such as `VITEHUB_CONSOLE_ENV_KEYS=<current key>,<old key>`, in place of VITEHUB_CONSOLE_ENV_KEY, and restart the Console. If the old key is lost, set the value again.",
      why: ({ name, stage }: { name?: unknown, stage?: unknown }) => `A key that this Console does not have sealed ${String(name)} of ${String(stage)}, so it cannot open the value. VITEHUB_CONSOLE_ENV_KEY or VITEHUB_CONSOLE_ENV_KEYS does not hold that key.`,
    },
    CONSOLE_FORWARD_RATE_LIMITED: {
      fix: "Wait the seconds in the Retry-After header, then send the call again. A script or an Agent that calls the app through the Console must wait between calls.",
      why: ({ limit, retryAfter }: { limit?: unknown, retryAfter?: unknown }) => `You sent ${String(limit)} calls to this app through the Console in one minute, which is the most that the Console sends for one person. The next call can go in ${String(retryAfter)} seconds.`,
    },
    CONSOLE_HOSTED_COMMENTS_ACCESS_ENDED: {
      fix: "Sign in to the comments again. A member must still be in the team of the project, and a guest needs an invite pass that is not revoked or expired, from a member who is still in the team.",
      why: "The access of this person to the hosted Comments ended: they left the team, or their invite pass was revoked or expired.",
    },
    CONSOLE_HOSTED_COMMENTS_CODE_INVALID: {
      fix: "Sign in to the comments again. The embed must redeem the code of `#vhc=` once, within 2 minutes, with the PKCE verifier of the challenge that it sent to `/comments/<project>/authorize`.",
      why: "The sign-in code of the hosted Comments is unknown, used, expired, of another project, or the PKCE verifier does not match its challenge.",
    },
    CONSOLE_HOSTED_COMMENTS_NOT_FOUND: {
      fix: "Check the project id in the URL of the embed, and that the project is still in the Console. The Comments API has only the routes of the comments overlay.",
      why: "The Console has no hosted Comments project or route for this URL.",
    },
    CONSOLE_HOSTED_COMMENTS_REQUEST_REFUSED: {
      fix: "Call the hosted Comments API from the embed of the Console origin, with `credentials: \"omit\"`, a JSON body, and `Authorization: Bearer <token>` from `/comments/<project>/redeem`.",
      why: ({ reason }: { reason?: unknown }) => `The Console refused the hosted Comments call: ${String(reason)}`,
    },
    CONSOLE_HOSTED_COMMENTS_RETURN_INVALID: {
      fix: "Leave out `return`, or send the registered project URL without a query or a fragment.",
      why: ({ site }: { site?: unknown }) => `The page that asked for the comments sign-in is not ${String(site)}, the URL of the project in the Console.`,
    },
    CONSOLE_HOSTED_COMMENTS_TOKEN_INVALID: {
      fix: "Sign in to the comments again, so the embed gets a new token. A token lasts 12 hours and works only for its project.",
      why: "The bearer token of the hosted Comments call is missing, unknown, expired, or of another project.",
    },
    CONSOLE_MCP_AUTHORIZATION_FAILED: {
      why: ({ message }: ConsoleMcpFailure) => message,
      fix: "Start the sign-in again. The server must publish RFC 9728 metadata that names an authorization server with client registration.",
      data: ({ status }: ConsoleMcpFailure) => ({ status }),
    },
    CONSOLE_MCP_LIST_TOO_LONG: {
      why: ({ kind }: { kind: string }) => `The MCP server sent more than 20 pages of ${kind}. The Console shows no part of a list that it cannot read fully.`,
      fix: "Make the MCP server send its tools, resources, resource templates, or prompts in 20 pages or fewer, such as with more items in each page.",
      data: { status: 502 },
    },
    CONSOLE_MCP_SIGNED_OUT: {
      why: ({ message }: ConsoleMcpFailure) => message,
      fix: "Sign in again. For a token, connect again with a new one.",
      data: ({ status }: ConsoleMcpFailure) => ({ status }),
    },
    CONSOLE_MCP_SIGN_IN_NOT_SAVED: {
      why: ({ message }: ConsoleMcpFailure) => message,
      fix: "Sign in to the MCP server again. The call may have run, so check its result on the server before you send it again.",
      data: ({ status }: ConsoleMcpFailure) => ({ status }),
    },
    CONSOLE_MCP_UNREACHABLE: {
      why: ({ message }: ConsoleMcpFailure) => message,
      fix: "Check that the server runs and that the URL is its Streamable HTTP endpoint, such as /mcp.",
      data: ({ status }: ConsoleMcpFailure) => ({ status }),
    },
    CONSOLE_NOT_FOUND: {
      why: ({ message }: ConsoleMcpFailure) => message,
      fix: "Reload the Console to see the current data.",
      data: ({ status }: ConsoleMcpFailure) => ({ status }),
    },
    CONSOLE_OPERATION_NOT_FOUND: {
      why: ({ name }: { name: string }) => `The Console has no account operation ${JSON.stringify(name)}.`,
      fix: "Update the vitehub CLI and the Console to the same version. The MCP tools of /mcp/account list the operations.",
    },
    CONSOLE_OPERATION_UNCONFIRMED: {
      why: ({ name }: { name: string }) => `${name} changes or deletes data that you cannot get back.`,
      fix: ({ key }: { key: string }) => `Ask the user to agree, then send ${key}: true. In the CLI, pass --yes.`,
    },
    CONSOLE_PROJECT_IN_TRASH: {
      why: ({ url }: { url: string }) => `${url} is in the Trash of this team. A team links a URL one time, and an app in Trash keeps its URL.`,
      fix: "Restore the app from Trash in the Console, with `vitehub trash restore app <id>`, or with the restore_from_trash tool. `vitehub trash list` shows its id. To link the URL as a new app, delete the app forever from Trash in the Console first.",
    },
    CONSOLE_PROJECT_URL_INVALID: {
      why: ({ value }: { value: string }) => `"${value}" is not a project URL.`,
      fix: "Use the https:// URL of the app, such as https://app.example.com. Plain http:// works only for private hosts on a Console configured to allow them.",
    },
    CONSOLE_PROJECT_URL_PRIVATE: {
      why: ({ hostname }: { hostname: string }) => `${hostname} is a private address. This Console links only apps that it can reach on the public internet.`,
      fix: "Link a public https:// URL of the app: deploy the app, or expose it through a tunnel. If the tunnel points to a dev server, add only the tunnel hostname to Vite's `server.allowedHosts` (`vite.server.allowedHosts` in Nuxt). For a ViteHub app on Node.js, set `vitehub({ publicUrl })` to the public origin, without the mount path. Keep the mount path in the URL you link. Only a Console that you run yourself, next to its apps, can link a private address, with VITEHUB_CONSOLE_ALLOW_PRIVATE=true on that Console.",
    },
    CONSOLE_REQUEST_INVALID: {
      why: ({ message }: ConsoleMcpFailure) => message,
      fix: "Reload the Console. If this continues, deploy the Console and the server from the same build.",
      data: ({ status }: ConsoleMcpFailure) => ({ status }),
    },
    CONSOLE_SITE_OPERATION_UNSUPPORTED: {
      why: ({ operation, operations }: { operation?: unknown, operations?: unknown }) => `${String(operation)} is not an operation of a site. A site that the Console keeps comments for runs only ${String(operations)}.`,
      fix: "Call one of these operations, or link the app as a ViteHub app to use its other operations.",
    },
    CONSOLE_TEAM_SLUG_IN_TRASH: {
      why: "A team in Trash uses this slug. A team keeps its slug while it is in Trash.",
      fix: "Choose another slug, or leave it out to get one from the name. An owner or admin of the team in Trash can restore it, or an owner can delete it forever in the Console to free the slug.",
    },
    CONSOLE_TRASH_PURGE_FORBIDDEN: {
      why: "Only a person who is signed in to the Console deletes an app or a team forever. An API key, the vitehub CLI, and an MCP client cannot.",
      fix: "Open Trash in the Console and choose Delete forever. A key or an Agent can restore the item with trash.restore, or leave it in Trash.",
    },
    CONSOLE_TRASH_RESTORE_SCOPE_MISSING: {
      why: "This MCP connection lacks the teams:write scope. Restoring a team from Trash needs it, as moving a team to Trash does.",
      fix: "Connect the MCP client to the Console again and approve the teams:write scope, or restore the team on the Trash page of the Console. Restoring an app needs no scope.",
    },
    CONSOLE_VITE_HUB_BUILD_MISSING: {
      why: ({ file }: { file: string }) => `The Console needs ${file}, which the vite-hub build writes.`,
      fix: "Build vite-hub with `vp run -t vite-hub#build`, then build the Console again.",
    },
  },
})
