import { describe, expect, it } from "vitest"

import { htmlToMarkdownText } from "../src/html-text.ts"

describe("htmlToMarkdownText", () => {
  it("writes the Markdown text of an HTML email and unwraps layout tags", async () => {
    const html = [
      "<html><head><title>Hi</title><style>p { color: red }</style></head><body>",
      "<div style=\"padding: 8px\"><table role=\"presentation\"><tr><td>",
      "<h1>Welcome Ada &amp; Bob</h1>",
      "<p style=\"color: red\">Join the <strong class=\"brand\">Docs</strong> team. It&#39;s   free.</p>",
      "<p><a style=\"color: blue\" href=\"https://example.com/?a=1&amp;b=2\">Open it</a></p>",
      "<ul><li>One</li><li>Two</li></ul>",
      "</td></tr><tr><td><div>First cell</div><span>and more</span></td></tr></table></div>",
      "<footer><p>Line one<br>Line two</p></footer>",
      "</body></html>",
    ].join("")

    await expect(htmlToMarkdownText(html)).resolves.toBe([
      "# Welcome Ada & Bob",
      "",
      "Join the **Docs** team. It's free.",
      "",
      "[Open it](https://example.com/?a=1&b=2)",
      "",
      "- One",
      "- Two",
      "",
      "First cell",
      "",
      "and more",
      "",
      "Line one  ",
      "Line two",
    ].join("\n"))
  })

  it("reads text after a blank line as HTML text, not as Markdown", async () => {
    const cases = [
      ["<p>Hi team,\n\nthe export fails at 80%.</p>", "Hi team, the export fails at 80%."],
      ["<p>Error log:\n\n    at exportRows (export.ts:42)</p>", "Error log: at exportRows (export.ts:42)"],
      ["<p>Error log:\n\n```\nTypeError: rows is undefined\n```</p>", "Error log: \\`\\`\\` TypeError: rows is undefined \\`\\`\\`"],
      ["<p>See the invoice:\n\n[invoice]: https://example.com/invoice/7</p>", "See the invoice: \\[invoice\\]: https://example.com/invoice/7"],
      ["<div>Order\n\n    <p>Total: $40</p>\n    <p><a href=\"https://example.com/pay\">Pay now</a></p></div>", "Order\n\nTotal: $40\n\n[Pay now](https://example.com/pay)"],
    ]
    for (const [html, text] of cases) await expect(htmlToMarkdownText(html!)).resolves.toBe(text)
  })

  it("writes b, i and s as Markdown and unwraps tags that Markdown has no syntax for", async () => {
    const cases = [
      ["<p>Hi <b>Ada</b>, you paid <strong>$40</strong> for <i>Pro</i> and <em>Support</em>.</p>", "Hi **Ada**, you paid **$40** for *Pro* and *Support*."],
      ["<p>Was <s>$50</s> <strike>$45</strike> <del>$42</del></p>", "Was ~~$50~~ ~~$45~~ ~~$42~~"],
      ["<p>Plus <u>VAT</u>, <mark>due</mark> on day 1<sup>st</sup> as H<sub>2</sub>O <abbr>ok</abbr></p>", "Plus VAT, due on day 1st as H2O ok"],
      ["<p>Thanks</p><small>Sent by Docs</small>", "Thanks\n\nSent by Docs"],
      ["<dl><dt>Plan</dt><dd>Pro</dd></dl><p>End</p>", "Plan\n\nPro\n\nEnd"],
      ["<p><custom-tag>Kept</custom-tag> text</p>", "Kept text"],
    ]
    for (const [html, text] of cases) await expect(htmlToMarkdownText(html!)).resolves.toBe(text)
  })

  it.each([
    ["<p>Total<small> (tax included)</small> due Friday.</p>", "Total (tax included) due Friday."],
    ['<a href="https://example.com">Pay <small>now</small></a>', "[Pay now](https://example.com)"],
  ])("unwraps small inline in %s", async (html, text) => {
    await expect(htmlToMarkdownText(html)).resolves.toBe(text)
  })

  it.each([
    ["<p>Replace &lt;name&gt; with your name.</p>", "Replace \\<name> with your name."],
    ["<p>Literal &amp;copy;</p>", "Literal \\&copy;"],
    ["<p>1&#46; First line</p>", "1\\. First line"],
    ["<p>Refund &#32; total: $40</p>", "Refund total: $40"],
  ])("normalizes and escapes text across entity boundaries in %s", async (html, text) => {
    await expect(htmlToMarkdownText(html)).resolves.toBe(text)
  })

  it("keeps the text of tags inside preformatted text", async () => {
    await expect(htmlToMarkdownText("<pre><code>a <b>bold</b> &amp;lt; c</code></pre>")).resolves.toBe("```\na bold &lt; c\n```")
  })

  it("keeps preformatted text as written", async () => {
    await expect(htmlToMarkdownText("<pre><code>a  &lt;b&gt;\n  c</code></pre>")).resolves.toBe("```\na  <b>\n  c\n```")
  })
})
