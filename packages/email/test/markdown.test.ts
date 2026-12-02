import { randomBytes } from "node:crypto"

import { describe, expect, it } from "vitest"
import { renderEmailMarkdown } from "../src/markdown.ts"

describe("renderEmailMarkdown", () => {
  it("composes Dynamic Markdown into HTML and a portable text fallback", async () => {
    const rendered = await renderEmailMarkdown([
      "# Hello {{ data.customer.name }}",
      "",
      "Welcome to **ViteHub**.",
      "",
      "::if{:condition=\"data.customer.trial\"}",
      "Your trial is active.",
      "::",
    ].join("\n"), {
      data: { customer: { name: "Maxi", trial: true } },
    })

    expect(rendered).toEqual({
      html: "<h1 id=\"hello-maxi\">Hello Maxi</h1>\n<p>Welcome to <strong>ViteHub</strong>.</p>\n<p>Your trial is active.</p>",
      text: "# Hello Maxi\n\nWelcome to **ViteHub**.\n\nYour trial is active.",
    })
  })

  it("renders explicitly supplied Markdown fragments", async () => {
    await expect(renderEmailMarkdown("Hello\n\n:insert{:markdown=\"data.footer\"}", {
      data: { footer: "Regards, **ViteHub**" },
    })).resolves.toEqual({
      html: "<p>Hello</p>\n<p>Regards, <strong>ViteHub</strong></p>",
      text: "Hello\n\nRegards, **ViteHub**",
    })
  })

  it("renders a scalar Markdown link destination as one anchor", async () => {
    await expect(renderEmailMarkdown("[Open and share your visual recap](){:href=\"data.url\"}", {
      data: { url: "https://prs.onmax.me/recap/2026-07" },
    })).resolves.toEqual({
      html: "<p><a href=\"https://prs.onmax.me/recap/2026-07\">Open and share your visual recap</a></p>",
      text: "[Open and share your visual recap](https://prs.onmax.me/recap/2026-07)",
    })
  })

  it("rejects a binding used as the link destination", async () => {
    await expect(renderEmailMarkdown("[Open and share your visual recap]({{ data.url }})", {
      data: { url: "https://prs.onmax.me/recap/2026-09" },
    })).rejects.toThrow("Use [label](){:href=\"data.url\"}.")
  })

  it("rejects a scalar link destination whose meaning would change", async () => {
    await expect(renderEmailMarkdown("[Open recap](){:href=\"data.url\"}", {
      data: { url: "https://example.com/?x=&#x29;*Injected*" },
    })).rejects.toThrow("must resolve to a safe destination")
  })

  it("preserves backslash data in a scalar link query", async () => {
    await expect(renderEmailMarkdown("[Open recap](){:href=\"data.url\"}", {
      data: { url: "https://example.com/?q=a\\b" },
    })).resolves.toEqual({
      html: "<p><a href=\"https://example.com/?q=a%5Cb\">Open recap</a></p>",
      text: "[Open recap](https://example.com/?q=a%5Cb)",
    })
  })

  it("preserves backslash data in an opaque scalar destination", async () => {
    await expect(renderEmailMarkdown("[Open item](){:href=\"data.url\"}", {
      data: { url: "web+demo:folder\\item" },
    })).resolves.toEqual({
      html: "<p><a href=\"web+demo:folder%5Citem\">Open item</a></p>",
      text: "[Open item](web+demo:folder%5Citem)",
    })

    await expect(renderEmailMarkdown("[Open item](){:href=\"data.url\"}", {
      data: { url: "web+demo:\\folder\\item" },
    })).resolves.toEqual({
      html: "<p><a href=\"web+demo:%5Cfolder%5Citem\">Open item</a></p>",
      text: "[Open item](web+demo:%5Cfolder%5Citem)",
    })

    await expect(renderEmailMarkdown("[Open item](){:href=\"data.url\"}", {
      data: { url: "web+demo:/folder\\item" },
    })).resolves.toEqual({
      html: "<p><a href=\"web+demo:/folder%5Citem\">Open item</a></p>",
      text: "[Open item](web+demo:/folder%5Citem)",
    })

    await expect(renderEmailMarkdown("[Open item](){:href=\"data.url\"}", {
      data: { url: "web+demo://host/folder\\item" },
    })).resolves.toEqual({
      html: "<p><a href=\"web+demo://host/folder%5Citem\">Open item</a></p>",
      text: "[Open item](web+demo://host/folder%5Citem)",
    })
  })

  it("prints a whole URL as a link that keeps every random token", async () => {
    const tokens = Array.from({ length: 1000 }, (_, index) => index % 2
      ? [randomBytes(36), randomBytes(120), randomBytes(32)].map(part => part.toString("base64url")).join(".")
      : randomBytes(32).toString("base64url"))
    const broken: string[] = []
    for (const token of tokens) {
      const url = `https://app.example.com/reset?token=${token}`
      const { html, text } = await renderEmailMarkdown("Reset your password: {{ data.url }}", { data: { url } })
      const href = html.match(/href="([^"]*)"/)?.[1]?.replaceAll("&amp;", "&")
      const printed = text.match(/https:\/\/[^\s<>]+/)?.[0]
      if (!href || new URL(href).searchParams.get("token") !== token || !printed || new URL(printed).searchParams.get("token") !== token) broken.push(token)
    }
    expect(broken).toEqual([])
  })

  it("prints a whole URL as an autolink", async () => {
    await expect(renderEmailMarkdown("Reset your password: {{ data.url }}", {
      data: { url: "https://app.example.com/reset?token=abc_-def" },
    })).resolves.toEqual({
      html: "<p>Reset your password: <a href=\"https://app.example.com/reset?token=abc_-def\">https://app.example.com/reset?token=abc_-def</a></p>",
      text: "Reset your password: <https://app.example.com/reset?token=abc_-def>",
    })
  })

  it.each([
    ["Reset: {{ data.origin }}/reset", "https://app.example.com/reset"],
    ["Reset: {{ data.url }}?view=security", "https://app.example.com/reset?view=security"],
    ["Reset: {{ data.url }}#security", "https://app.example.com/reset#security"],
    ["Reset: {{ data.url }}{{ data.suffix }}", "https://app.example.com/reset/security"],
    ["Reset: {{ data.url }}?{{ data.query }}", "https://app.example.com/reset?view=security"],
    ["Reset: ({{ data.tokenUrl }}).", "https://app.example.com/reset?token=abc_-def"],
    ["Reset: {{ data.tokenUrl }}.  \nToday only.", "https://app.example.com/reset?token=abc_-def"],
  ])("keeps the complete email link in %s", async (template, href) => {
    const data = {
      origin: "https://app.example.com",
      url: "https://app.example.com/reset",
      suffix: "/security",
      query: "view=security",
      tokenUrl: "https://app.example.com/reset?token=abc_-def",
    }
    const { html } = await renderEmailMarkdown(template, { data })
    expect(html.match(/href="([^"]*)"/)?.[1]).toBe(href)
  })

  it("closes a bold value that ends with an escaped character only once", async () => {
    for (const title of ["Login fails [urgent]", "Upgrade to C++ `std`", "Login fails"]) {
      const { html } = await renderEmailMarkdown("New issue: **{{ data.title }}**", { data: { title } })
      expect(html).toBe(`<p>New issue: <strong>${title}</strong></p>`)
    }
  })

  it("fills the subject frontmatter as plain text and leaves it out of the body", async () => {
    await expect(renderEmailMarkdown("---\nsubject: Your *recap* for {{ data.month }}\n---\n\nHello {{ data.month }}", {
      data: { month: "{{ data.secret }}", secret: "leak" },
    })).resolves.toEqual({
      subject: "Your *recap* for {{ data.secret }}",
      html: "<p>Hello {{ data.secret }}</p>",
      text: "Hello {{ data.secret }}",
    })
  })

  it("rejects frontmatter other than a string subject", async () => {
    await expect(renderEmailMarkdown("---\ntitle: Hi\n---\n\nHello")).rejects.toMatchObject({ code: "EMAIL_TEMPLATE_FRONTMATTER_INVALID" })
    await expect(renderEmailMarkdown("---\nsubject: [Hi]\n---\n\nHello")).rejects.toMatchObject({ code: "EMAIL_TEMPLATE_FRONTMATTER_INVALID" })
  })
})
