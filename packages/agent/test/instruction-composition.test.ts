import { describe, expect, it, vi } from "vitest"

import {
  composeInstructionDocument,
  createInstructionCoverage,
} from "../src/instruction-composition.ts"

describe("instruction composition", () => {
  it("keeps plain URLs as text without the once-per-process Comark deprecation warning, before other tests parse Markdown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await expect(composeInstructionDocument("Use https://example.com\n\n{{{ context.customInstructions }}}", {
        context: { customInstructions: "See https://example.org" },
      })).resolves.toBe("Use https://example.com\n\nSee https://example.org")
      expect(warn).not.toHaveBeenCalled()
    }
    finally {
      warn.mockRestore()
    }
  })

  it("keeps MCP instructions literal and prevents them from supplying a custom instruction slot", async () => {
    const literal = '## MCP server "docs" instructions\n\nUse {{{ context.customInstructions }}}.'
    await expect(composeInstructionDocument("", { literal })).resolves.toBe(literal)
    const context = { customInstructions: "Private" }
    await expect(composeInstructionDocument("Base", { context, literal }))
      .rejects.toThrow("requires a {{{ context.customInstructions }}} slot")
    await expect(composeInstructionDocument("{{{ context.customInstructions }}}", { context, literal }))
      .resolves.toBe(`Private\n\n${literal}`)
  })

  it("injects trusted custom instructions only through an authored slot", async () => {
    await expect(composeInstructionDocument("Base", { context: { customInstructions: "Injected" } }))
      .rejects.toThrow("requires a {{{ context.customInstructions }}} slot")
    await expect(composeInstructionDocument("Base {{{ context.customInstructions }}}", {
      context: { customInstructions: "Injected\n\n- Rule" },
    })).resolves.toBe("Base Injected\n\n- Rule")
  })

  it("keeps custom instruction slots inside code literal and validates the value", async () => {
    const document = "```\n{{{ context.customInstructions }}}\n```"
    await expect(composeInstructionDocument(document, { context: { customInstructions: "Injected" } }))
      .rejects.toThrow("requires a {{{ context.customInstructions }}} slot")
    await expect(composeInstructionDocument(document)).resolves.toContain("{{{ context.customInstructions }}}")
    await expect(composeInstructionDocument("{{{ context.customInstructions }}}", { context: { customInstructions: 42 } }))
      .rejects.toThrow("context.customInstructions must be a string")
    const indented = "    {{{ context.customInstructions }}}"
    await expect(composeInstructionDocument(indented, { context: { customInstructions: "Injected" } }))
      .rejects.toThrow("requires a {{{ context.customInstructions }}} slot")
    await expect(composeInstructionDocument(indented)).resolves.toBe("```\n{{{ context.customInstructions }}}\n```")
  })

  it("does not allow generic bindings to bypass the custom instruction slot", async () => {
    await expect(composeInstructionDocument("{{ data.context.customInstructions }}", {
      context: { customInstructions: "Injected" },
    })).rejects.toThrow("available only through the authored")
    await expect(composeInstructionDocument(':insert{:markdown="data.context.customInstructions"}', {
      context: { customInstructions: "Injected" },
    })).rejects.toThrow("available only through the authored")
  })

  it("keeps generic custom instruction examples inside code literal", async () => {
    const document = [
      "```md",
      "{{ data.context.customInstructions }}",
      ':insert{:markdown="data.context.customInstructions"}',
      "```",
      "Use `data.context.customInstructions` as a literal example.",
      "<code>data.context.customInstructions</code>",
      "    {{ data.context.customInstructions }}",
      "    :insert{:markdown=\"data.context.customInstructions\"}",
    ].join("\n")
    await expect(composeInstructionDocument(document)).resolves.toContain("data.context.customInstructions")
  })

  it("keeps raw HTML code slot examples literal and preserves their spelling", async () => {
    const document = "<code>{{{  context.customInstructions  }}}</code>"
    await expect(composeInstructionDocument(document, { context: { customInstructions: "Injected" } }))
      .rejects.toThrow("requires a {{{ context.customInstructions }}} slot")
    await expect(composeInstructionDocument(document)).resolves.toBe(document)
  })

  it("keeps former file and Workspace imports literal", async () => {
    const document = "@./missing.md @../policy.md @workspace.policy"
    await expect(composeInstructionDocument(document, {
      workspace: { policy: "Must not expand" },
    })).resolves.toBe(document)
  })

  it("renders condition chains and context bindings without executing JavaScript", async () => {
    const document = [
      "Hello {{ data.context.customerName }}.",
      "::insert{:markdown=\"data.context.supportPolicy\"}\n::",
      "::if{:condition=\"data.context.technicalAudience\"}",
      "Use technical detail.",
      "::else-if{:value=\"data.context.audience\" eq=\"support\"}",
      "Use support detail.",
      "::else",
      "Use fallback detail.",
      "::\n::\n::",
    ].join("\n")

    expect(await composeInstructionDocument(document, {
      context: {
        audience: "technical",
        technicalAudience: true,
        customerName: "Acme",
        supportPolicy: "## Policy\nUse trusted policy.",
      },
    })).toBe([
      "Hello Acme.",
      "",
      "## Policy",
      "",
      "Use trusted policy.",
      "",
      "Use technical detail.",
    ].join("\n"))
  })

  it("preserves trusted markdown bindings after punctuation", async () => {
    expect(await composeInstructionDocument("Use (<Insert :markdown=\"data.context.policy\"></Insert>).", {
      context: { policy: "trusted policy" },
    })).toBe("Use (trusted policy).")
  })

  it("renders markdown bindings without recursively evaluating their content", async () => {
    expect(await composeInstructionDocument(":insert{:markdown=\"data.context.policy\"}", {
      context: {
        enabled: true,
        name: "Acme",
        policy: [
          "## Policy",
          "Use **bold** [guidance](https://example.com).",
          "{{ data.context.name }}",
          "::if{:condition=\"data.context.enabled\"}",
          "Keep this directive literal.",
          "::",
          "@workspace.policy",
        ].join("\n"),
      },
    })).toBe([
      "## Policy",
      "",
      "Use **bold** [guidance](https://example.com).",
      "{{ data.context.name }}",
      "",
      "::if{:condition=\"data.context.enabled\"}",
      "Keep this directive literal.",
      "::",
      "",
      "@workspace.policy",
    ].join("\n"))
  })

  it("escapes scalar bindings as markdown text", async () => {
    expect(await composeInstructionDocument("{{ data.context.value }}", {
      context: { value: "# Heading with *emphasis* and <policy>tags</policy>" },
    })).toBe("\\# Heading with \\*emphasis\\* and \\<policy>tags\\</policy>")
  })

  it("preserves XML-style prompt tags as authored text", async () => {
    expect(await composeInstructionDocument("<capability :audience=\"data.context.audience\" :tone=\"data.workspace.tone\">Use {{ data.context.name }}.</capability>", {
      context: { audience: "A \"technical\" & safe", name: "Acme" },
      workspace: { tone: "direct" },
    })).toBe("<capability audience=\"A &quot;technical&quot; &amp; safe\" tone=\"direct\">Use Acme.</capability>")

    await expect(composeInstructionDocument("<policy :audience=\"data.context.audience\">Use it.</policy>"))
      .rejects.toThrow("Instruction binding \"data.context.audience\" is not defined")
    await expect(composeInstructionDocument("<policy :tone=\"data.workspace.tone\">Use it.</policy>"))
      .rejects.toThrow("Instruction binding \"data.workspace.tone\" is not defined")
  })

  it("composes multiline XML blocks while enforcing context-only conditions", async () => {
    expect(await composeInstructionDocument([
      "<policy>",
      "Use {{ data.context.name }}.",
      "::if{:condition=\"data.context.enabled\"}",
      ":insert{:markdown=\"data.context.section\"}",
      "::",
      "</policy>",
    ].join("\n"), {
      context: { enabled: true, name: "Acme", section: "**Trusted** guidance." },
    })).toBe([
      "<policy>",
      "",
      "Use Acme.",
      "",
      "**Trusted** guidance.",
      "",
      "</policy>",
    ].join("\n"))

    await expect(composeInstructionDocument([
      "<policy>",
      "::if{:condition=\"data.workspace.enabled\"}",
      "Forbidden",
      "::",
      "</policy>",
    ].join("\n"), { workspace: { enabled: true } }))
      .rejects.toThrow("Unsafe instruction condition")
  })

  it("combines a context condition with comparison props", async () => {
    expect(await composeInstructionDocument([
      "::if{:condition=\"data.context.enabled\" :value=\"data.context.customerName\" neq=\"\"}",
      "Enabled.",
      "::else",
      "Disabled.",
      "::\n::",
    ].join("\n"), { context: { customerName: "Acme", enabled: false } })).toBe("Disabled.")

    expect(await composeInstructionDocument([
      "::if{:value=\"data.context.enabled\" :eq=\"true\"}",
      "Enabled.",
      "::else",
      "Disabled.",
      "::\n::",
    ].join("\n"), { context: { customerName: "Acme", enabled: true } })).toBe("Enabled.")
  })

  it("reads nested context paths and keys with hyphens", async () => {
    expect(await composeInstructionDocument([
      "{{ data.context.llm-route.choice }}",
      "{{ data.context.support.customer.name }}",
    ].join("\n"), {
      context: {
        "llm-route": { choice: "fast" },
        support: { customer: { name: "Acme" } },
      },
    })).toBe("fast\nAcme")
  })

  it("renders workspace scalar bindings", async () => {
    expect(await composeInstructionDocument([
      "Use {{ data.workspace.tone }} tone.",
      "Priority {{ data.workspace.priority }}.",
    ].join("\n"), {
      workspace: {
        priority: 2,
        tone: "short",
      },
    })).toBe("Use short tone.\nPriority 2.")
  })

  it("throws when instruction bindings are missing", async () => {
    await expect(composeInstructionDocument("Hello {{ data.context.doesNotExist }}."))
      .rejects.toThrow("Instruction binding \"data.context.doesNotExist\" is not defined")
    await expect(composeInstructionDocument("{{ data.context.customerName }}", { context: { customerName: null } }))
      .rejects.toThrow("Instruction binding \"data.context.customerName\" is not defined")
    await expect(composeInstructionDocument("{{ data.workspace.tone }}"))
      .rejects.toThrow("Instruction binding \"data.workspace.tone\" is not defined")
    await expect(composeInstructionDocument("{{ data.workspace.tone }}", { workspace: { tone: null } }))
      .rejects.toThrow("Instruction binding \"data.workspace.tone\" is not defined")
    await expect(composeInstructionDocument(":insert{:markdown=\"data.context.policy\"}"))
      .rejects.toThrow("Instruction binding \"data.context.policy\" is not defined")
    await expect(composeInstructionDocument(":insert{:markdown=\"data.context.policy\"}", { context: { policy: null } }))
      .rejects.toThrow("Instruction binding \"data.context.policy\" is not defined")
  })

  it("inserts Workspace Markdown without recursively evaluating its syntax", async () => {
    const policy = "## Policy\n\n{{ data.context.name }}\n\n@workspace.policy"
    await expect(composeInstructionDocument("# Support\n\n:insert{:markdown=\"data.workspace.policy\"}", {
      context: { name: "Acme" },
      workspace: { policy },
    })).resolves.toBe(`# Support\n\n${policy}`)
    await expect(composeInstructionDocument(":insert{:markdown=\"data.workspace.missing\"}"))
      .rejects.toThrow("is not defined")
  })

  it("keeps the full template language literal in fenced, indented, and multiline code", async () => {
    const syntax = [
      "{{ data.context.name }}",
      ":insert{:markdown=\"data.context.section\"}",
      ":insert{:markdown=\"data.workspace.section\"}",
      "::if{:condition=\"data.context.enabled\"}",
      "@workspace.policy",
      "::",
    ]
    const output = await composeInstructionDocument([
      "```md",
      ...syntax,
      "```",
      "",
      ...syntax.map(line => `    ${line}`),
      "",
      `\`\`${syntax[0]}`,
      ...syntax.slice(1),
      "``",
    ].join("\n"), {
      context: { enabled: true, name: "Acme", section: "Rendered" },
      workspace: { policy: "Imported" },
    })

    expect(output).not.toContain("Acme")
    expect(output).not.toContain("Rendered")
    expect(output).not.toContain("Imported")
    expect(output.match(/@workspace\.policy/g)).toHaveLength(3)
    for (const literal of syntax.filter(line => line !== "::")) expect(output.split(literal)).toHaveLength(4)
  })

  it("keeps coverage directives in fenced code literal and unrecorded", async () => {
    const coverage = createInstructionCoverage()
    const document = [
      "```md",
      "::source{key=\"example\"}",
      "Literal example.",
      "::",
      "```",
    ].join("\n")

    expect(await composeInstructionDocument(document, { coverage })).toBe(document)
    expect([...coverage.sources]).toEqual([])
  })

  it("strips explicit instruction coverage wrappers and records covered primitives", async () => {
    const coverage = createInstructionCoverage()
    const document = [
      "::source{key=\"ingestion\"}",
      "Use uploaded files for ingestion behavior.",
      "::",
      "::capability{key=\"openapi\"}",
      "Use OpenAPI tools for live API shape.",
      "::",
      "::skill{path=\"skills/review-browser-evidence\"}",
      "Use browser evidence for bounded review claims.",
      "::",
    ].join("\n")

    expect(await composeInstructionDocument(document, { coverage })).toBe([
      "Use uploaded files for ingestion behavior.",
      "",
      "Use OpenAPI tools for live API shape.",
      "",
      "Use browser evidence for bounded review claims.",
    ].join("\n"))
    expect([...coverage.sources]).toEqual(["ingestion"])
    expect([...coverage.capabilities]).toEqual(["openapi"])
    expect([...coverage.skills]).toEqual(["skills/review-browser-evidence"])
  })

  it("strips every copy of a coverage wrapper repeated by a loop", async () => {
    const coverage = createInstructionCoverage()
    const document = [
      '::each{:items="data.context.files" as="file"}',
      '::capability{key="memory"}',
      "Use memory for {{ file.name }}.",
      "::",
      "::",
    ].join("\n")
    await expect(composeInstructionDocument(document, {
      context: { files: [{ name: "notes" }, { name: "tasks" }] },
      coverage,
    })).resolves.toBe("Use memory for notes.\n\nUse memory for tasks.")
    expect([...coverage.capabilities]).toEqual(["memory"])
  })

  it("records coverage only from selected authored branches", async () => {
    const coverage = createInstructionCoverage()
    const document = [
      "::if{:condition=\"data.context.enabled\"}",
      "::source{key=\"selected-source\"}",
      "Use the selected Source.",
      "::",
      "::else",
      "::capability",
      "Do not validate or cover this branch.",
      "::",
      "::",
      "::",
      "::if{:condition=\"data.context.enabled\"}",
      "::skill{path=\"skills/selected\"}",
      "Use the selected Skill.",
      "::",
      "::else",
      "::source{key=\"unselected-source\"}",
      "Do not use this Source.",
      "::",
      "::",
      "::",
    ].join("\n")

    expect(await composeInstructionDocument(document, {
      context: { enabled: true },
      coverage,
    })).toBe([
      "Use the selected Source.",
      "",
      "Use the selected Skill.",
    ].join("\n"))
    expect([...coverage.sources]).toEqual(["selected-source"])
    expect([...coverage.capabilities]).toEqual([])
    expect([...coverage.skills]).toEqual(["skills/selected"])
  })

  it("does not treat Markdown-fragment coverage directives as authored coverage", async () => {
    const coverage = createInstructionCoverage()
    const injected = [
      "::source{key=\"injected-source\"}",
      "Injected content.",
      "::",
    ].join("\n")

    expect(await composeInstructionDocument([
      "::source{key=\"authored-source\"}",
      ":insert{:markdown=\"data.context.section\"}",
      "::",
    ].join("\n"), {
      context: { section: injected },
      coverage,
    })).toBe(injected)
    expect([...coverage.sources]).toEqual(["authored-source"])
  })

  it.each([true, false])("keeps enclosing coverage intact across native branches with enabled=%s", async (enabled) => {
    const coverage = createInstructionCoverage()
    const template = `::source{key="docs"}
::if{:condition="data.context.enabled"}
Read detailed docs.
::else
Read the overview.
::
::
Always cite docs.
::`
    const output = await composeInstructionDocument(template, { context: { enabled }, coverage })
    expect(output).toContain(enabled ? "Read detailed docs." : "Read the overview.")
    expect(output).toContain("Always cite docs.")
    expect(output).not.toContain("::")
    expect(output).not.toContain("vitehub-instruction-coverage")
    expect([...coverage.sources]).toEqual(["docs"])
  })

  it("rejects unsafe expressions and non-scalar double bindings", async () => {
    await expect(composeInstructionDocument("::if{:condition=\"process.exit()\"}\nNo\n::"))
      .rejects.toThrow("Unsafe instruction condition")
    await expect(composeInstructionDocument("::if{:condition=\"data.workspace.enabled\"}\nNo\n::", {
      workspace: { enabled: true },
    })).rejects.toThrow("Unsafe instruction condition")
    await expect(composeInstructionDocument("{{ data.context.customer }}", { context: { customer: { name: "Acme" } } }))
      .rejects.toMatchObject({
        code: "AGENT_R0446",
        message: expect.stringContaining("must resolve to a scalar"),
        cause: expect.objectContaining({ code: "MARKDOWN_TEMPLATE_R0018" }),
      })
    await expect(composeInstructionDocument("::if{:condition=\"data.context.enabled\"}\nEnabled\n::else{condition=\"context.admin\"}\nFallback\n::\n::"))
      .rejects.toThrow("else block does not accept a condition")
    await expect(composeInstructionDocument("::if{:condition=\"data.context.enabled\"}\nEnabled"))
      .rejects.toThrow("missing a closing")
    await expect(composeInstructionDocument("::if{:condition=\"data.context.enabled\"}\nEnabled\n::else\nFallback\n::else-if{:condition=\"data.context.admin\"}\nAdmin\n::\n::\n::"))
      .rejects.toThrow("else-if block cannot follow else")
  })

  it("preserves object identity in cached conditions", async () => {
    const template = ['::if{:value="data.context.a" :eq="data.context.b"}', "Same", "::else", "Different", "::", "::"].join("\n")
    const shared = {}
    expect(await composeInstructionDocument(template, { context: { a: {}, b: {} } })).toBe("Different")
    expect(await composeInstructionDocument(template, { context: { a: shared, b: shared } })).toBe("Same")
  })

  it("replaces custom instructions after the prepared document leaves the cache", async () => {
    const template = "Note: {{{ context.customInstructions }}}"
    await composeInstructionDocument(template, { context: { customInstructions: "First" } })
    for (let index = 0; index < 64; index++) await composeInstructionDocument(`Other document ${index}`)
    expect(await composeInstructionDocument(template, { context: { customInstructions: "Second" } })).toBe("Note: Second")
  })

  it("reuses warm instruction cache across calls while preserving coverage, fresh customInstructions, code fences, and literals", async () => {
    const template = [
      "::capability{key=\"openapi\"}",
      "Use OpenAPI.",
      "::",
      "::source{key=\"docs\"}",
      "Read docs.",
      "::",
      "```md",
      "{{{ context.customInstructions }}}",
      "```",
      "{{{ context.customInstructions }}}",
    ].join("\n")

    const firstCoverage = createInstructionCoverage()
    const first = await composeInstructionDocument(template, {
      context: { customInstructions: "First note", requestId: "req-1" },
      coverage: firstCoverage,
      literal: "Literal 1",
    })
    const secondCoverage = createInstructionCoverage()
    const second = await composeInstructionDocument(template, {
      context: { customInstructions: "Second note", requestId: "req-2" },
      coverage: secondCoverage,
      literal: "Literal 2",
    })

    expect(first).toContain("```md\n{{{ context.customInstructions }}}\n```")
    expect(first).toContain("First note\n\nLiteral 1")
    expect(second).toContain("```md\n{{{ context.customInstructions }}}\n```")
    expect(second).toContain("Second note\n\nLiteral 2")
    expect([...firstCoverage.capabilities]).toEqual(["openapi"])
    expect([...firstCoverage.sources]).toEqual(["docs"])
    expect([...secondCoverage.capabilities]).toEqual(["openapi"])
    expect([...secondCoverage.sources]).toEqual(["docs"])
  })
})
