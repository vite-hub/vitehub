import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "nostics"

export const markdownTemplateErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/markdown-template/diagnostics",
  codes: {
    MARKDOWN_TEMPLATE_R0002: withFix("Bind the condition to a `data.<path>` path that the template may read, or to a JSON literal, such as `:condition=\"data.ready\"`."),
    MARKDOWN_TEMPLATE_B0001: withFix("Pass a path that starts with `./`, ends with `.template.md`, and uses `/` between folders, such as `./review/PULL_REQUEST.template.md`."),
    MARKDOWN_TEMPLATE_B0002: withFix("Remove the empty, `.`, and `..` folders from the path, such as `./review/PULL_REQUEST.template.md` in place of `./review/../PULL_REQUEST.template.md`."),
    MARKDOWN_TEMPLATE_BINDING_IN_CODE: {
      why: ({ path }: { path: string }) => `The binding "{{ ${path} }}" is inside inline code or a code block, so the template shows it as text and does not fill it.`,
      fix: "Move the binding out of the code, such as `**{{ data.repository }}**` in place of `` `{{ data.repository }}` ``. To show a value as code, put the Markdown in `data`, such as `` `vitejs/vite` ``, and insert it with `:insert{:markdown=\"data.<path>\"}`.",
    },
    MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA: {
      why: ({ path }: { path: string }) => `The binding "${path}" does not start with \`data.\`. A template reads each value from \`data\`, so "${path}" is never defined.`,
      fix: "Start each binding with `data.`: write `{{ data.name }}` in place of `{{ name }}`, and `:href=\"data.url\"` in place of `:href=\"url\"`. Pass the same values in `data`. Inside `::each`, a binding can also start with the item name, such as `{{ file.name }}`.",
    },
    MARKDOWN_TEMPLATE_EACH_ITEMS: {
      why: ({ path, found }: { path: string, found: string }) => `The \`::each\` items "${path}" ${found}, so the block has no list to repeat.`,
      fix: "Bind `:items` to a `data.<path>` that holds an array, such as `::each{:items=\"data.files\" as=\"file\"}`. Pass an empty array to render nothing.",
    },
    MARKDOWN_TEMPLATE_EACH_PROPS: {
      why: ({ detail }: { detail: string }) => detail,
      fix: "Give `::each` a bound `:items` prop and an optional `as` name, such as `::each{:items=\"data.files\" as=\"file\"}`. The name is a plain identifier other than `data`, `frontmatter`, `meta`, and `props`. Without `as`, the name is `item`. To repeat table rows, put the whole table, with its header, inside `::each`.",
    },
    MARKDOWN_TEMPLATE_R0011: withFix("Pass a link value in the template data that is a safe URL, such as an `https:` or relative URL without spaces at the ends, control characters, backslashes, or HTML character references."),
    MARKDOWN_TEMPLATE_R0012: withFix("Pass a link value in the template data that is a safe URL, such as an `https:` or relative URL without spaces at the ends, control characters, backslashes, or HTML character references."),
    MARKDOWN_TEMPLATE_R0013: withFix("Pass a link value in the template data that is a safe URL, such as an `https:` or relative URL without spaces at the ends, control characters, backslashes, or HTML character references."),
    MARKDOWN_TEMPLATE_R0014: withFix("Pass the template text as a string to `renderMarkdownTemplate()`, or use `renderMarkdownFile()` with the path of a template file."),
    MARKDOWN_TEMPLATE_R0015: withFix("Write `::else-if` and `::else` blocks only inside the `::if` block that they follow, as in `::if{:condition=\"data.ready\"}` ... `::else` ... `::`."),
    MARKDOWN_TEMPLATE_R0017: withFix("Add the value that the message names to the `data` that you pass to the renderer, or remove its binding from the template."),
    MARKDOWN_TEMPLATE_R0018: withFix("Bind the value that the message names to a string, number, or boolean in `data`, or use `:insert{:markdown=\"data.<path>\"}` for a Markdown fragment."),
    MARKDOWN_TEMPLATE_R0020: withFix("Give each `:insert` a bound `:markdown` prop with an allowed `data.<path>` that holds a Markdown string, such as `:insert{:markdown=\"data.summary\"}`."),
    MARKDOWN_TEMPLATE_R0021: withFix("Put the `:insert` on its own line with blank lines around it, or pass a fragment that is one paragraph."),
    MARKDOWN_TEMPLATE_R0022: withFix("Remove the condition from the `::else` block, or use `::else-if{:condition=\"data.<path>\"}` for a branch with a condition."),
    MARKDOWN_TEMPLATE_R0023: withFix("Put `::else` last in its `::if` block, and move each `::else-if` before it."),
    MARKDOWN_TEMPLATE_R0024: withFix("Give `::if` and `::else-if` a bound `:condition` or `:value` prop, such as `::if{:condition=\"data.ready\"}`, and use only the `eq`, `neq`, `gt`, `gte`, `lt`, and `lte` props next to it."),
    MARKDOWN_TEMPLATE_R0025: withFix("Write `::else-if` and `::else` blocks only inside the `::if` block that they follow, as in `::if{:condition=\"data.ready\"}` ... `::else` ... `::`."),
    MARKDOWN_TEMPLATE_R0026: withFix("Put `::else` last in its `::if` block, and move each `::else-if` before it."),
    MARKDOWN_TEMPLATE_R0027: withFix("Remove the condition from the `::else` block, or use `::else-if{:condition=\"data.<path>\"}` for a branch with a condition."),
    MARKDOWN_TEMPLATE_R0029: withFix("Add a closing `::` line for each `::if`, `::else-if`, and `::else` block of the template."),
    MARKDOWN_TEMPLATE_R0030: withFix("Remove the `:srcdoc` binding from the template, and write the iframe content as static markup."),
    MARKDOWN_TEMPLATE_R0031: withFix("Remove the binding of the HTML event-handler attribute, such as `:onclick`, from the template."),
    MARKDOWN_TEMPLATE_R0032: withFix("Remove the `:style` binding from the template, and use a static `style` attribute or a class."),
    MARKDOWN_TEMPLATE_R0033: withFix("Write the link as `[label](){:href=\"data.<path>\"}` in place of `{{ }}` in the link destination."),
  },
})
