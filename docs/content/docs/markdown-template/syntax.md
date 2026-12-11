---
title: Template syntax
description: Bind values, attributes, conditions, loops, and trusted Markdown fragments in Markdown templates.
navigation.title: Syntax
navigation.order: 3
icon: i-lucide-code
---

Markdown templates use Comark syntax for explicit data bindings, conditions, loops, and fragments. None of these constructs evaluate JavaScript, call functions, or read globals.

## Bind values and attributes

`{{ data.path }}` inserts a string, number, or boolean as escaped text. A standalone binding whose value is a whole `http`, `https`, `ftp`, or `mailto` URL becomes an autolink, such as `<https://example.com/reset?token=a_b>`, so no escape changes the link. Inside a link label or when the URL continues outside the binding (as in `{{ data.origin }}/reset`), it stays text. Missing, null, or non-scalar values fail the render. Dotted paths read nested objects, such as `{ customer: { name: 'Acme' } }`. Paths read only own enumerable properties, plus array `length`.

Use Comark's colon-prefixed attributes for dynamic links and XML attributes:

```md
[Open review](){:href="data.reviewUrl"}

<policy :audience="data.audience">Review {{ data.title }}.</policy>
```

Build the full URL in TypeScript. ViteHub encodes characters that could break the Markdown. It rejects unsafe or unclear links, such as `javascript:`, `data:`, control characters, and malformed percent escapes. Bound XML attributes are escaped. Bindings and components also work in multiline XML blocks.

## Select conditional content

Use `:condition` for a truthy check, or pair `:value` with comparison props. A `:` prefix binds a data path or parses a JSON literal. Comparison props without `:` are plain strings. `condition` and `value` must have the `:` prefix: `::if{condition="data.trial"}` throws `MARKDOWN_TEMPLATE_R0024`.

```md
::if{:condition="data.enabled" :value="data.count" :gte="2" :lt="5"}
Show the small active batch.
::else-if{:value="data.status" eq="paused"}
The batch is paused.
::else
No active batch.
::
::
::
```

- `eq` and `neq` check strict equality.
- `gt`, `gte`, `lt`, and `lte` compare two numbers or two strings.
- Every comparison on a branch must match. A missing value or binding never matches, not even with `neq`.
- `:value` with no comparison is a truthy check. A falsy `:condition` always skips the branch.
- The first matching branch wins. ViteHub does not evaluate the other branches.
- Close each component, including `else-if` and `else`, with its own `::` line. Nested chains follow the same Comark rules.
- `else` takes no props and comes last.

Conditions never run JavaScript, call functions, or read globals. Compute compound logic in TypeScript and pass a boolean.

## Repeat content for each item

`::each` repeats its content once for each item of an array. Bind the array with `:items`, and name the item with `as`. Without `as`, the name is `item`. Inside the block, a binding can start with the item name or with `data.`.

```md
::each{:items="data.files" as="file"}
- {{ file.path }} ({{ file.status }})
::

::each{:items="data.files" as="file"}
| File | Status |
| --- | --- |
| {{ file.path }} | {{ file.status }} |
::
```

- Repeated list items become one list. If the loop body is a single table, its header appears once and its rows repeat. A body with tables and other blocks repeats as written, with separate tables per item. Put the whole table, including its header, inside `::each`.
- An empty array renders nothing. A missing value or a value that is not an array throws `MARKDOWN_TEMPLATE_EACH_ITEMS`.
- `::each` blocks nest, and `::if` works inside them, such as `::if{:condition="file.binary"}`.
- `as` is a plain identifier, and it cannot be `data`, `frontmatter`, `meta`, or `props`. The item name is not defined after the block.
- Email templates infer the array as `Array<...>` with the item fields that the block reads. Direct `.template.md` imports accept `Record<string, unknown>`.

## Insert trusted Markdown

Use `{{ data.summary }}` for escaped text and `:insert{:markdown="data.summary"}` to keep Markdown formatting. For `summary: '**Ready**'`:

| Template | Result |
| --- | --- |
| `{{ data.summary }}` | Literal text `**Ready**`, with the asterisks escaped. |
| `:insert{:markdown="data.summary"}` | Markdown `**Ready**`, which renders as **Ready**. |

`Insert` is a ViteHub component in Comark syntax. `:markdown` reads a string from `data`. To insert headings, lists, or several paragraphs, put `:insert` on its own line with blank lines around it:

```md
:insert{:markdown="data.summary"}
```

The container form also works:

```md
::insert{:markdown="data.summary"}
::
```

Next to punctuation, Comark does not parse the colon shorthand. Use the paired tag form instead:

```md
Use (<Insert :markdown="data.policy"></Insert>).
```

- Every fragment must be a string.
- Inline fragments can only contain inline Markdown. Block Markdown in an inline position fails the render.
- Comark parses fragments as plain Markdown without evaluating bindings or components inside them.
- Comark may change the spelling of literal component attributes.
- `@./policy.md` stays literal. Render shared templates in TypeScript and pass the output as fragment data.

::warning
Fragments are trusted input. The renderer does not make untrusted instructions safe for an Agent. Build or validate fragments before rendering them.
::
