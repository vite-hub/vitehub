---
title: Console MCP client
description: Connect the Console to your app's MCP server or another one, sign in with OAuth or a token, and call tools as several accounts side by side.
navigation.title: MCP client
navigation.order: 13
navigation.group: Use the Console
icon: i-lucide-cable
---

Use **MCP client** to run tools, get prompts and read resources and skill files. You can compare results from several accounts side by side. The ViteHub Console server connects over Streamable HTTP as the Console user. Agents and API keys cannot use these connections.

You do not set anything in the app. Open the [ViteHub Console](/docs/console) and select **MCP client** in the account sidebar. The page belongs to you, not to one app, so the same connections show in every app. The app needs no `@modelcontextprotocol/sdk` and no `console` option for it.

## MCP inside an app

When an app announces an MCP server, its sidebar and its Overview also list **MCP**. This page is the same client, with the server of this app already chosen. It shows your connections to that server and no other. When you have none, **Connect** opens the sign-in for that server, so you do not type its URL.

The connections stay yours: a connection that you make here also shows on the **MCP client** page, and one that you make there shows here. A sign-in to the server of the app returns to the **MCP** page of the app. A sign-in to another server returns to the **MCP client** page. Anyone who can open the app sees **MCP**, because the connection and its credentials belong to the person, not to the app. [Section limits](/docs/console/account/members) of a member do not apply to it.

The Console decides that an app has an MCP server from the same metadata as the suggestions below. An app with `mcp: { auth: false }` serves no `/.well-known/oauth-protected-resource`, so **MCP** does not show for it. Connect to its URL from the **MCP client** page.

The page suggests the servers that the apps of your active team announce in their [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) metadata at `/.well-known/oauth-protected-resource`, such as an app's own [`/mcp`](/docs/mcp). The Console checks at most 20 apps of the team. To connect to another server, enter its full URL, such as `https://example.com/mcp`. URLs, OAuth endpoints and redirects must use HTTPS.

## Inspect a connection

Select the server name to switch accounts, add an account or connect to another server. The sidebar shows the views the server supports. On a narrow screen, open the menu next to the server name to change views.

- In **Tools**, select a tool, fill in its arguments and choose **Run**. Use **Run as** to compare accounts.
- In **Prompts**, select a prompt and choose **Get prompt** to see the messages it returns.
- In **Resources**, select a resource or fill in a URI template and choose **Read**.
- **Skills** lists the [skill files](/docs/console/skills) the server exposes as `skill://` resources. Select a file such as `SKILL.md` and choose **Read** to inspect its contents.
- Open **Server** to see session details, reconnect or disconnect.
- Open **Doctor** below **Server** to check how MCP clients handle the tool list and results.

The Console reads all pages of a list of tools, resources or prompts in one MCP session. A list of more than 20 pages fails with [`CONSOLE_MCP_LIST_TOO_LONG`](/docs/development/diagnostics/console_mcp_list_too_long).

## Check client compatibility

In **Doctor**, under **Tool list compatibility**, open **Clients** and select a client to see which tools it changes or drops. Select a marked cell to see the rule. **Fixes** groups the changes you can make to the server. **Token cost** breaks the estimate down by tool. The total above the report includes the server instructions.

After you run a tool, **Doctor** shows **Result compatibility** for each account above the tool list report. The token estimate covers the text of the answer, or its structured content if it has no text. Go back to **Tools** to see the same arguments and results.

The Console includes the same [is-mcp-ok](https://ismcpok.dev) interface as the website. Opening it needs no project trust prompt. The check runs in your browser on the data the Console already received. It uses client rules and estimates Claude tokens. It does not send data to those clients, run tools again, or measure billed usage.

## Private MCP servers

The Console refuses private addresses, such as `localhost` and `10.0.0.8`. To use an MCP server that listens only on your computer or network:

- Run a [self-hosted Console](/docs/console/get-started#self-host-the-console) on the same computer or network with `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`. It then also accepts `http:` for private addresses.
- Or put the server behind an HTTPS tunnel and connect to the tunnel URL.

::warning
Every MCP request starts on the Console server. On a self-hosted Console with `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`, any signed-in person can make it send requests to its network. Give accounts only to people you trust with that network.
::

## Sign in with OAuth

When a server answers `401`, the page runs the [MCP authorization flow](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization). It reads the protected resource metadata that `WWW-Authenticate` names, finds the authorization server through RFC 8414 or OpenID Connect discovery, and registers a public client (RFC 7591). You sign in with PKCE `S256`, `state` and `resource` (RFC 8707), plus `offline_access` when offered. The browser returns to `<console origin>/mcp-client/callback`, such as `https://console.vitehub.dev/mcp-client/callback`, where the Console checks a supplied `iss` (RFC 9207). Register that URL when a server needs a fixed callback.

The sign-in finishes for the person who started it, even when you switch to another team before you come back. The Console then opens the new connection on the MCP client page.

A rejected access token is refreshed, and without a refresh token the connection shows **Signed out**. **Disconnect** ends the MCP session and revokes the tokens when the server names a revocation endpoint (RFC 7009). For a server without OAuth, choose **Token** and paste a bearer token.

Each connection has its own grant and MCP session, so **Run as** can send one call through several accounts on the same server and show the results side by side.

## Where connections live

Each connection belongs to one person and works in every project. A person can keep 20 connections. The Console keeps it in its own database, sealed with its secret, so connections stay across restarts. When several Console instances share the database, a refreshed grant is kept even when another request saves the same connection at that time. A disconnect, a newer sign-in or a newer refresh still wins. If other saves win five tries in a row, the call fails with [`CONSOLE_MCP_SIGN_IN_NOT_SAVED`](/docs/development/diagnostics/console_mcp_sign_in_not_saved). Sign in again and check the result of the call before you send it again, because the Console does not know if it ran. Tokens, refresh tokens, PKCE verifiers and client registrations never reach the browser or the app.
