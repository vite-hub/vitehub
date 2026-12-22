---
title: Configure comments
description: Set the access policy, add subject kinds, react to mentions, and choose the Database.
navigation.title: Configure operations
navigation.order: 22
icon: i-lucide-settings
---

## Access: `authorize`

```ts [server/comments.ts]
import { defineComments } from 'vite-hub/comments'

export default defineComments({
  authorize: ({ user, actor, action, thread, subject }) => {
    if (action === 'read') return true
    // Agents and guests may not delete. Editors may resolve any thread of a doc.
    if (action === 'delete') return !actor && thread?.author.id === user?.id
    return action !== 'resolve' || (subject?.kind === 'doc' && user?.role === 'editor')
  },
})
```

| Field | Meaning |
| --- | --- |
| `user` | The signed-in user, including application fields such as `role`, or `null`. Stored authors and mention suggestions contain only `id`, `name`, and `image`. |
| `actor` | The Agent Invoker when an agent acts for `user`. |
| `action` | `read`, `write`, `resolve`, or `delete`. |
| `thread` | The thread the action is about. Not set for `create`, `list`, and `users`. |
| `subject` | The subject of `thread`, of the new thread for `create`, or of the `list` filter. Not set for `users` or an unfiltered `list`. |

Return `true` to allow. The policy runs for every operation on every surface: the Console, the CLI, MCP, agents, and the overlay API.

- `user` comes from `identify` for the call's request, as in the overlay API. Without `identify`, it is the Console user.
- Without `authorize`, the default policy of [Decide who can comment](/docs/comments/configure#decide-who-can-comment) applies. Operations run only after the Console admits the call to its Comments section. So without `identify`, those people may do all that their grant allows. Anonymous people may act only on the dev server, as guests.
- Creating a thread asks `read`, then `write`, with its subject. Mention suggestions ask `read`, then `write`, with no thread or subject.
- Each operation on a thread asks `read` first. A thread you may not read looks missing: `get` returns `null`, and `reply`, `edit`, `delete`, `resolve`, and `reopen` fail with `COMMENTS_R0002`.
- Signed-in people who may read a thread can edit their own messages. To delete their own messages, they also need `write`. Nobody else edits a message. An Agent has no such right, even for the author: `edit` needs `write`, and `delete` needs `delete`.
- `delete` covers other people's messages. Deleting a whole thread, or its first message, needs `delete` unless every message in it is yours.
- `resolve` covers resolving and reopening.
- `list` asks `read` for each thread, up to 16 checks at once, and drops threads you may not read.
- `users()` suggests people only to someone who may `write`, and only from authors of threads you may read.

The operations also sit behind the Console section `comments`, so `console.authorize` decides who reaches them at all.

## Subjects

Each thread is about a subject: `{ kind, id }`. `kind` picks the numbering scope.

| Kind | `id` | Scope |
| --- | --- | --- |
| `page` | An app path such as `/pricing` | `site` |
| `content` | `<collection>/<id>` | `site` |

Numbers are unique in a scope, so `?comment=3` names one thread of the site. Define custom kinds with `defineCommentSubject()` as in [Comments in your own UI](/docs/comments/configure#comments-in-your-own-ui).

## Mentions

Mention checks, people sources, and `onMention` work the same as on pages: see [Mention people](/docs/comments/configure#mention-people) and [Notify mentioned people](/docs/comments/configure#notify-mentioned-people). `users({ query, threadId?, subject? })` leaves out people that `canMention` refuses for that thread or subject. `comments.reply` also replies to a resolved thread, which stays resolved, and the comment UI keeps a reply box there.

## Overlay

The overlay is the `comments` page tool from [Turn comment mode on and off](/docs/comments/configure#turn-comment-mode-on-and-off). It works without the Console, also for guests when `authorize` allows them. `vitehub({ comments: { overlay: false } })` removes it.

## Database

With `server/comments.ts` and no `database` option, `vitehub()` turns the Database on, and Comments use the default Database. Without a Database Definition, that is the implicit `default` Database, as for the Content default store. `database: false` fails the build with `COMMENTS_B0001`. To pick another Database, set `comments: { database: '<name>' }` in your ViteHub config (see [Turn Comments on in a ViteHub app](/docs/comments/configure#turn-comments-on-in-a-vitehub-app)).

For Postgres, set `comments: { dialect: 'postgresql' }`. To wire the tables yourself, add `commentsSchema` from `vite-hub/comments/database` (SQLite, libSQL, D1) or `commentsPostgresSchema` from `vite-hub/comments/database/postgres` to your Database Definition.
