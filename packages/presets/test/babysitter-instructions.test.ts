import { describe, expect, it } from "vitest"

import { composeInstructionDocument } from "../../agent/src/instruction-composition.ts"
import { babysitterInstructions as buildInstructions } from "../src/babysitter/instructions.ts"

describe("Babysitter instructions", () => {
  const babysitterInstructions = buildInstructions(false)

  it("allows a reviewer and follow-up commits only when the pass requests review", () => {
    const enabled = buildInstructions(true)
    for (const rule of ["Do not start another model", "Make at most one repair commit per pass.", "then call pushRepair."]) {
      expect(babysitterInstructions).toContain(rule)
      expect(enabled).not.toContain(rule)
    }
    expect(enabled).toContain("Use only the review method in the code-review block. Without that block, do not start a reviewer.")
    expect(enabled).toContain("Make at most one repair commit unless the code-review block requests review.")
    expect(enabled).toContain("follow the code-review block if present before pushRepair.")
    expect(enabled).toContain("Use commitRepair for each round")
    expect(enabled).toContain("Push once after review and validation")
  })

  it("renders the Babysitter wait contract without unsupported tool or JSON examples", async () => {
    const rendered = await composeInstructionDocument(babysitterInstructions.replace("{{{ instructions }}}", "Agent instructions."))
    expect(rendered).toContain('set wait.kind to "checks" and wait.headSha to the current HEAD SHA')
    expect(rendered).toContain('set wait.kind to "external" and wait.reason to the reproduced blocker and action needed')
    expect(rendered).toContain('set wait.wake.kind to "checks", wait.wake.repository to that owner/name and wait.wake.headSha to the dependent SHA')
    expect(rendered).toContain('set wait.wake.kind to "pull-request", wait.wake.repository to its owner/name and wait.wake.number to the parent PR number')
    expect(rendered).toContain("omit wait.wake")
    expect(rendered).toContain("set wait.requiresHuman to true")
    expect(rendered).toContain("For a service outage or uncertain recovery, omit wait.requiresHuman")
    expect(rendered).toContain("set reviewedHead to the current HEAD SHA")
    expect(rendered).toContain("Dependency installation is optional")
    expect(rendered).toContain("rely on hosted CI, and name the install failure in your result")
    expect(rendered).not.toContain("update_plan")
    expect(rendered).not.toContain('include wait: { kind: "checks"')
    expect(rendered).not.toContain("use wake:")
  })

  it("makes a flake that the base tip's CI passed the pass's work", () => {
    expect(babysitterInstructions).toContain("the host's live-base-attribution block verifies")
    expect(babysitterInstructions).toContain("not as proof that the live tip still fails")
    expect(babysitterInstructions).toContain("fix the flake at its root in this PR and never report it as inherited without live CI proof")
  })

  it("names no review service or repository", () => {
    expect(babysitterInstructions).not.toMatch(/pullfrog|codex-connector|vite-hub\/vitehub|repair-main/i)
  })
})
