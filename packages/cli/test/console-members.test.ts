import { invitationsCreate, membersUpdate } from "@vite-hub/internal/console-operations"
import { operationInputJsonSchema } from "@vite-hub/internal/operations"
import { describe, expect, it } from "vitest"

import { consoleSession } from "./fake-console.ts"

describe("vitehub members and invitations", () => {
  it("lists, changes, and removes members", async () => {
    const { console, run } = await consoleSession()

    const list = await run(["members", "list"])
    expect(list.text).toMatch(/^id\s+name\s+email\s+role\s+apps\nm1\s+Ada\s+ada@example.com\s+owner\s+all\nm2\s+Bob\s+bob@example.com\s+member\s+all, read only\n$/)

    const writer = await run(["members", "update", "m2", "--access", "write"])
    expect(writer.text).toBe("Bob is now member and reaches every app of the team, to change.\n")
    expect(console.requests.at(-1)?.body).toEqual({ access: "write", id: "m2" })
    expect((await run(["members", "list"])).text).toMatch(/m2\s+Bob\s+bob@example.com\s+member\s+all\n$/)

    const limited = await run(["members", "update", "m2", "--project-ids", "p-docs"])
    expect(limited.text).toBe("Bob is now member and reaches 1 app of the team: p-docs.\n")
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", projectIds: ["p-docs"] })

    const sections = await run(["members", "update", "m2", "--project-sections", "{\"p-docs\":[\"comments:read\",\"site\"]}"])
    expect(sections.text).toBe("Bob is now member and reaches 1 app of the team: p-docs [comments:read site].\n")
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", projectSections: { "p-docs": ["comments:read", "site"] } })
    const listed = await run(["members", "list"])
    expect(listed.text).toMatch(/m2\s+Bob\s+bob@example.com\s+member\s+p-docs \[comments:read site\]\n$/)

    const cleared = await run(["members", "update", "m2", "--project-sections", "{}", "--json"])
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", projectSections: {} })
    expect(cleared.json).toMatchObject({ member: { projectIds: ["p-docs"] } })
    expect(cleared.json).not.toHaveProperty("member.projectSections")

    const malformed = await run(["members", "update", "m2", "--project-sections", "comments"])
    expect(malformed.exitCode).toBe(2)
    expect(malformed.stderr).toContain("--project-sections comments is not JSON")

    const update = await run(["members", "update", "m2", "--role", "admin"])
    expect(update.text).toBe("Bob is now admin.\n")
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", role: "admin" })

    const refused = await run(["members", "remove", "m2", "--json"])
    expect(refused.exitCode).toBe(1)
    const removed = await run(["members", "remove", "m2", "--yes"])
    expect(removed.text).toBe("Removed Bob from the team.\n")
    expect(console.requests.at(-1)?.body).toEqual({ confirm: true, id: "m2" })
  })

  it("shows the refusal of a member who manages", async () => {
    const { run } = await consoleSession({ role: "member" })
    const result = await run(["invitations", "create", "--email", "eve@example.com"])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Only owners and admins of the team invite people.")
  })

  it("invites by email or by GitHub login, resends, and cancels", async () => {
    const { console, run } = await consoleSession()

    const byEmail = await run(["invitations", "create", "--email", "eve@example.com", "--role", "admin"])
    expect(byEmail.text).toContain("Invited eve@example.com as admin.")
    expect(byEmail.text).toContain("https://console.example.com/invite/i1")

    const byGitHub = await run(["invitations", "create", "--github", "octocat", "--json"])
    expect(byGitHub.json).toMatchObject({ created: true, invitation: { invitee: "@octocat", role: "member" } })
    expect(byGitHub.stdout).not.toContain("octocat@")
    expect(byGitHub.json).toMatchObject({ invitation: { access: "read", projectIds: null } })

    const writer = await run(["invitations", "create", "--email", "ivy@example.com", "--access", "write"])
    expect(writer.text).toContain("Invited ivy@example.com as member for every app of the team, to change.")
    expect(console.requests.at(-1)?.body).toEqual({ access: "write", email: "ivy@example.com" })

    const unknown = await run(["invitations", "create", "--github", "ghost"])
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toContain("Nobody with the GitHub login ghost")

    const limited = await run(["invitations", "create", "--email", "grace@example.com", "--project-ids", "p-docs", "--project-ids", "p-blog", "--project-sections", "{\"p-docs\":[\"comments:read\"]}"])
    expect(limited.text).toContain("Invited grace@example.com as member for 2 apps of the team: p-docs [comments:read], p-blog.")
    expect(console.requests.at(-1)?.body).toEqual({ email: "grace@example.com", projectIds: ["p-docs", "p-blog"], projectSections: { "p-docs": ["comments:read"] } })

    const none = await run(["invitations", "create", "--input", JSON.stringify({ email: "hal@example.com", projectIds: [] })])
    expect(none.text).toContain("Invited hal@example.com as member for no app of the team.")

    const list = await run(["invitations", "list"])
    expect(list.text).toMatch(/eve@example.com\s+admin\s+all/)
    expect(list.text).toMatch(/@octocat\s+member\s+all, read only/)
    expect(list.text).toMatch(/ivy@example.com\s+member\s+all\s/)
    expect(list.text).toMatch(/grace@example.com\s+member\s+p-docs \[comments:read\], p-blog/)
    expect(list.text).toMatch(/hal@example.com\s+member\s+none/)

    const resend = await run(["invitations", "resend", "i1"])
    expect(resend.text).toContain("Renewed the invitation of eve@example.com.")

    const canceled = await run(["invitations", "cancel", "i1", "--yes"])
    expect(canceled.text).toBe("Canceled the invitation of eve@example.com.\n")
    expect(console.requests.at(-1)?.body).toEqual({ confirm: true, id: "i1" })
  })

  it("gives the update_member and invite_member tools the same projectSections field as the CLI flag", () => {
    for (const operation of [membersUpdate, invitationsCreate]) {
      const schema = operationInputJsonSchema(operation)
      expect(schema, operation.name).toMatchObject({
        properties: { projectSections: { additionalProperties: { items: { pattern: expect.stringContaining(":read") }, minItems: 1, type: "array" }, type: "object" } },
      })
      expect(schema.required ?? [], operation.name).not.toContain("projectSections")
    }
  })

  it("lists and accepts the invitations of the signed-in person", async () => {
    const { run } = await consoleSession()
    const mine = await run(["invitations", "mine"])
    expect(mine.text).toMatch(/^id\s+team\s+role\s+expires\ni9\s+Beta\s+admin/)
    const accepted = await run(["invitations", "accept", "i9"])
    expect(accepted.text).toBe("Joined Beta as admin.\n")
  })
})
