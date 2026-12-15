---
title: Copy a page for an LLM
description: Copy a ViteHub docs page as Markdown, share its URL, or open it in ChatGPT or Claude.
navigation.title: Markdown pages
navigation.order: 10
icon: i-vscode-icons-file-type-markdown
---

Select **Copy page** next to the page title. Paste the Markdown into your chat or editor with your question. The text and code examples come without the site navigation.

If the browser blocks the copy, select **View as Markdown** in the message. Copy the text from the new tab.

## Use the page actions

Select the arrow next to **Copy page**. With a keyboard, focus **More page actions** and press Enter.

| Action | Result |
| --- | --- |
| View as Markdown | Opens the raw page in a new tab. |
| Copy Markdown URL | Copies the published URL, such as `https://vitehub.dev/raw/docs/kv.md`. |
| Open in ChatGPT | Starts a chat with a prompt that links to the published page. |
| Open in Claude | Starts a chat with the same prompt. |
| Set up MCP | Opens the [setup menu](#set-up-mcp) for coding agents. |

For example, both chat tools get this prompt for the KV overview.

```txt [Prompt]
Read https://vitehub.dev/raw/docs/kv.md from the ViteHub documentation. Use it as context to answer my questions and to help me apply it in my project.
```

On a local or preview site, **Copy page** and **View as Markdown** use the version you see. **Copy Markdown URL** and both chat tools use the published version on `vitehub.dev`.

## Set up MCP

The [ViteHub MCP server](/docs/console/mcp) lets your coding agent search and read the docs. Open **More page actions** and select **Set up MCP**. With a keyboard, press Right Arrow on **Set up MCP** to open the submenu. Press Left Arrow to return.

| Action | Result |
| --- | --- |
| Copy MCP server URL | Copies `https://vitehub.dev/mcp` for manual setup. |
| Add to Cursor | Opens the install prompt in Cursor. |
| Add to VS Code | Opens the install prompt in VS Code. |
| Set up other AI tools | Opens the setup guide for Claude Code, Codex, and other tools. |

If the browser blocks a URL copy, select the URL in the message and copy it manually.

## Build a raw URL

Add `/raw` before the path and `.md` after it.

| Rendered route | Raw Markdown route |
| --- | --- |
| `/docs` | `/raw/docs.md` |
| `/docs/<section>` | `/raw/docs/<section>.md` |
| `/docs/<section>/<page>` | `/raw/docs/<section>/<page>.md` |

For example, `/docs/getting-started/markdown-pages` becomes `/raw/docs/getting-started/markdown-pages.md`.

Raw pages turn site components into plain Markdown. A callout starts with a quoted label, such as `> **Tip**`. A tab label becomes a heading, and an interactive preview becomes a short note that links to the rendered page.

## Give an agent one page

Start with the compact index, pick one raw page, and keep its URL with the context.

```txt [Agent flow]
1. Fetch https://vitehub.dev/llms.txt.
2. Select one raw Markdown URL for the task.
3. Read that page and inspect the installed package contract.
4. Keep the URL in the final implementation report.
```

Add a second page only if the first links to a required concept or reference. Small context makes docs drift easier to find. Pick pages from the links in `https://vitehub.dev/llms.txt`.

## Paste context into another tool

Copy the section with its source URL. The other tool then knows where the text came from and can fetch the current page for more context.

```txt [Prompt context]
Source: https://vitehub.dev/raw/docs/agents/instructions.md

<paste the relevant Markdown section>
```

## Read local source

Agents contributing to this repository can read `docs/content/docs/` directly. In your own app, use the public raw URL so the context stays portable.

::note
Raw pages describe the current published docs. If an example disagrees with your installed exports or types, follow the installed package and report the difference.
::
