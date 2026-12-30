---
title: Comments
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Let your team pin comments on the pages of your live site, reply, resolve, and edit Content text in place.
navigation.order: 1
icon: i-lucide-message-square-text
---

::product-hero{install="vitehub add comments" headline="Pin review comments on live web pages." tagline="Define access with `defineComments()` from `vite-hub/comments`. Pin threads, sign in with GitHub, and sync to pull requests."}
  :landing-demo{name="comments"}
::

## How it works

::how-it-works
### [Decide who can comment](/docs/comments/configure#decide-who-can-comment)

ViteHub asks this function before each read and write that comes from a page.

```ts [server/comments.ts] {2} fragment
export const comments = defineComments({
  authorize: ({ user, action }) => action === 'read' || user?.github?.write === true,
})
```

| Person on `/pricing` | Read | Comment |
| --- | --- | --- |
| Ben, can push to the repository | Yes | Thread #1, "Shorter heading?" |
| Guest | Yes | `403` `COMMENTS_FORBIDDEN` |

### [Post to the pull request](/docs/comments/configure#post-comments-to-the-pull-request)

Reviewers see each preview thread on GitHub. It needs a GitHub App or a token.

```ts [server/comments.ts] {3} fragment
export const comments = defineComments({
  authorize: ({ user, action }) => action === 'read' || user?.github?.write === true,
  forge: { provider: 'github' },
})
```

| On the page | On the pull request |
| --- | --- |
| First thread | A summary, and a comment with the text |
| Reply | A comment of its own |
| Resolve | The thread's comment is hidden as resolved |

### [Read threads from code](/docs/comments/server-api#runtime-methods)

Server code skips `authorize`, so protect this route yourself.

```ts [server/api/open-threads.get.ts] {1} fragment
const [error, threads] = await comments.list({ subjectKind: 'page', status: 'open' })
if (error) throw error
// A page thread's subject id is the app path
return threads.map(thread => ({ n: thread.n, page: thread.subject.id }))
```

| Thread #1 | Answer |
| --- | --- |
| Open | `[{ "n": 1, "page": "/pricing" }]` |
| Resolved | `[]` |
::

## Use it when

| You need | Use |
| --- | --- |
| Pinned review threads on live pages | Comments |
| Private visitor forms with spam checks | [Forms](/docs/forms) |
| Custom shared rooms and live state | [Realtime](/docs/realtime) |

## Hosts

::support-matrix{rows="comments"}
::

[Compare Comments hosts](/docs/comments/hosts).

## Limits

- Messages allow 10,000 characters, 20 `@` mentions, and 10 attachments up to 5 MB each. SVG and HTML uploads are rejected.
- `list()` returns 200 threads by default, 500 at most. GitHub sessions last 7 days; push access rechecks every 5 minutes.
- Content edits allow 20,000 characters. Cursor movement sends updates at most every 80 ms. Without Realtime, an active, visible overlay refreshes threads every 30 seconds.

See [Limits and errors](/docs/comments/limits-and-errors).

## Next

- [Pin your first comment](/docs/comments/get-started)
- [Read the server API](/docs/comments/server-api)

::agent-only
Use Comments for pinned review threads on pages, in-place Content field edits, and numbered comment operations on custom subjects.

In a ViteHub app, enable Comments with `vitehub add comments` and export `defineComments()` from `server/comments.ts` using `vite-hub/comments`. Comments implies `database`; on Vercel and Netlify, configure a hosted Database (libSQL, D1, or Postgres). For Postgres, set `comments: { dialect: 'postgresql' }` in your [ViteHub config](/docs/comments/operations/configure#database). In a plain Vite app without `vite-hub`, install `@vite-hub/comments`, `drizzle-orm`, and `valibot`, and add `comments()` from `@vite-hub/comments/vite`. Never add `comments()` next to `vitehub()` (fails with `COMMENTS_B0003`).

Production builds require an explicit `authorize` policy for ViteHub Auth or `identify` users; without one, requests fail with `COMMENTS_POLICY_MISSING` (403). GitHub sign-in requires `VITEHUB_GITHUB_CLIENT_ID`, `VITEHUB_GITHUB_CLIENT_SECRET`, and a 32+ character `VITEHUB_SECRET`.

Server runtime methods (`comments.create()`, `list()`, `get()`, `reply()`, `resolve()`) return `[error, data]` and do not call `authorize`. Prove Comments by creating a thread, listing open page threads, verifying unauthorized writes return `COMMENTS_FORBIDDEN`, and checking pull request sync or Database persistence.
::
