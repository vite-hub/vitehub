---
title: Migrate existing templates
description: Update Markdown templates from the old syntax to Comark syntax across direct renders, Email, and Agent Instructions.
navigation.title: Migrate
navigation.order: 5
icon: i-lucide-arrow-right-left
---

The Comark syntax breaks old templates in direct render calls, imported files, Email, Agent Instructions, and progress summaries.

## Syntax changes

| Previous syntax | Comark syntax |
| --- | --- |
| `{{ name }}` | `{{ data.name }}` |
| `{{{ summary }}}` | `:insert{:markdown="data.summary"}` |
| `::if{enabled}` | `::if{:condition="data.enabled"}` |
| `::if{status === 'ready'}` | `::if{:value="data.status" eq="ready"}` |
| `::if{enabled && !draft}` | Compute `visible = enabled && !draft` in TypeScript, then use `::if{:condition="data.visible"}`. |
| `[Open]({{ url }})` | `[Open](){:href="data.url"}` |
| `<policy audience="{{ audience }}">` | `<policy :audience="data.audience">` |

`else-if` takes the same props as `if`. `else` takes none. Close every branch with `::`, then close the outer `if`. ViteHub does not translate old syntax. The render function and its `{ data }` option did not change.

## Common migration errors

A binding with an unrecognized root, such as `{{ name }}` or `:href="url"` on a link, fails with `MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA`. Use `data.` to read template data. At build time, Email reports `MARKDOWN_TEMPLATE_BINDING_IN_CODE` as the cause when it finds a binding in inline code or a code block, including the old `{{ name }}` form. The Markdown Template renderer itself keeps such bindings as text.

A binding that fills a whole link destination, such as `[Open]({{ data.url }})`, fails with `MARKDOWN_TEMPLATE_R0033`. Comark does not parse that form as a link and would output the brackets as text.
