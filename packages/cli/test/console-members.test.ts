import { invitationsCreate, membersUpdate } from "@vite-hub/internal/console-operations"
import { operationInputJsonSchema } from "@vite-hub/internal/operations"
import { describe, expect, it } from "vitest"

import { consoleEnv as env, fakeConsole } from "./fake-console.ts"
import { createProject, runSetup } from "./setup-helpers.ts"

describe("vitehub members and invitations", () => {
  it("lists, changes, and removes members", async () => {
    const home = await createProject()
    const console = fakeConsole()

    const list = await runSetup(["members", "list"], home, env(home), { fetch: console.fetch })
    expect(list.stdout).toMatch(/^id\s+name\s+email\s+role\s+apps\nm1\s+Ada\s+ada@example.com\s+owner\s+all\nm2\s+Bob\s+bob@example.com\s+member\s+all, read only\n$/)

    const writer = await runSetup(["members", "update", "m2", "--access", "write"], home, env(home), { fetch: console.fetch })
    expect(writer.stdout).toBe("Bob is now member and reaches every app of the team, to change.\n")
    expect(console.requests.at(-1)?.body).toEqual({ access: "write", id: "m2" })
    expect((await runSetup(["members", "list"], home, env(home), { fetch: console.fetch })).stdout).toMatch(/m2\s+Bob\s+bob@example.com\s+member\s+all\n$/)

    const limited = await runSetup(["members", "update", "m2", "--project-ids", "p-docs"], home, env(home), { fetch: console.fetch })
    expect(limited.stdout).toBe("Bob is now member and reaches 1 app of the team: p-docs.\n")
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", projectIds: ["p-docs"] })

    const sections = await runSetup(["members", "update", "m2", "--project-sections", "{\"p-docs\":[\"comments:read\",\"site\"]}"], home, env(home), { fetch: console.fetch })
    expect(sections.stdout).toBe("Bob is now member and reaches 1 app of the team: p-docs [comments:read site].\n")
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", projectSections: { "p-docs": ["comments:read", "site"] } })
    const listed = await runSetup(["members", "list"], home, env(home), { fetch: console.fetch })
    expect(listed.stdout).toMatch(/m2\s+Bob\s+bob@example.com\s+member\s+p-docs \[comments:read site\]\n$/)

    const cleared = await runSetup(["members", "update", "m2", "--project-sections", "{}", "--json"], home, env(home), { fetch: console.fetch })
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", projectSections: {} })
    expect(cleared.json).toMatchObject({ member: { projectIds: ["p-docs"] } })
    expect(cleared.json).not.toHaveProperty("member.projectSections")

    const malformed = await runSetup(["members", "update", "m2", "--project-sections", "comments"], home, env(home), { fetch: console.fetch })
    expect(malformed.exitCode).not.toBe(0)
    expect(malformed.stderr).toContain("--project-sections must be valid JSON")

    const update = await runSetup(["members", "update", "m2", "--role", "admin"], home, env(home), { fetch: console.fetch })
    expect(update.stdout).toBe("Bob is now admin.\n")
    expect(console.requests.at(-1)?.body).toEqual({ id: "m2", role: "admin" })

    const refused = await runSetup(["members", "remove", "m2", "--json"], home, env(home), { fetch: console.fetch })
    expect(refused.exitCode).toBe(1)
    const removed = await runSetup(["members", "remove", "m2", "--yes"], home, env(home), { fetch: console.fetch })
    expect(removed.stdout).toBe("Removed Bob from the team.\n")
    expect(console.requests.at(-1)?.body).toEqual({ confirm: true, id: "m2" })
  })

  it("shows the refusal of a member who manages", async () => {
    const home = await createProject()
    const console = fakeConsole({ role: "member" })
    const result = await runSetup(["invitations", "create", "--email", "eve@example.com"], home, env(home), { fetch: console.fetch })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Only owners and admins of the team invite people.")
  })

  it("invites by email or by GitHub login, resends, and cancels", async () => {
    const home = await createProject()
    const console = fakeConsole()

    const byEmail = await runSetup(["invitations", "create", "--email", "eve@example.com", "--role", "admin"], home, env(home), { fetch: console.fetch })
    expect(byEmail.stdout).toContain("Invited eve@example.com as admin.")
    expect(byEmail.stdout).toContain("https://console.example.com/invite/i1")

    const byGitHub = await runSetup(["invitations", "create", "--github", "octocat", "--json"], home, env(home), { fetch: console.fetch })
    expect(byGitHub.json).toMatchObject({ created: true, invitation: { invitee: "@octocat", role: "member" } })
    expect(byGitHub.stdout).not.toContain("octocat@")
    expect(byGitHub.json).toMatchObject({ invitation: { access: "read", projectIds: null } })

    const writer = await runSetup(["invitations", "create", "--email", "ivy@example.com", "--access", "write"], home, env(home), { fetch: console.fetch })
    expect(writer.stdout).toContain("Invited ivy@example.com as member for every app of the team, to change.")
    expect(console.requests.at(-1)?.body).toEqual({ access: "write", email: "ivy@example.com" })

    const unknown = await runSetup(["invitations", "create", "--github", "ghost"], home, env(home), { fetch: console.fetch })
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toContain("Nobody with the GitHub login ghost")

    const limited = await runSetup(["invitations", "create", "--email", "grace@example.com", "--project-ids", "p-docs,p-blog", "--project-sections", "{\"p-docs\":[\"comments:read\"]}"], home, env(home), { fetch: console.fetch })
    expect(limited.stdout).toContain("Invited grace@example.com as member for 2 apps of the team: p-docs [comments:read], p-blog.")
    expect(console.requests.at(-1)?.body).toEqual({ email: "grace@example.com", projectIds: ["p-docs", "p-blog"], projectSections: { "p-docs": ["comments:read"] } })

    const none = await runSetup(["invitations", "create", "--email", "hal@example.com", "--project-ids", "[]"], home, env(home), { fetch: console.fetch })
    expect(none.stdout).toContain("Invited hal@example.com as member for no app of the team.")

    const list = await runSetup(["invitations", "list"], home, env(home), { fetch: console.fetch })
    expect(list.stdout).toMatch(/eve@example.com\s+admin\s+all/)
    expect(list.stdout).toMatch(/@octocat\s+member\s+all, read only/)
    expect(list.stdout).toMatch(/ivy@example.com\s+member\s+all\s/)
    expect(list.stdout).toMatch(/grace@example.com\s+member\s+p-docs \[comments:read\], p-blog/)
    expect(list.stdout).toMatch(/hal@example.com\s+member\s+none/)

    const resend = await runSetup(["invitations", "resend", "i1"], home, env(home), { fetch: console.fetch })
    expect(resend.stdout).toContain("Renewed the invitation of eve@example.com.")

    const canceled = await runSetup(["invitations", "cancel", "i1", "--yes"], home, env(home), { fetch: console.fetch })
    expect(canceled.stdout).toBe("Canceled the invitation of eve@example.com.\n")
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
    const home = await createProject()
    const console = fakeConsole()
    const mine = await runSetup(["invitations", "mine"], home, env(home), { fetch: console.fetch })
    expect(mine.stdout).toMatch(/^id\s+team\s+role\s+expires\ni9\s+Beta\s+admin/)
    const accepted = await runSetup(["invitations", "accept", "i9"], home, env(home), { fetch: console.fetch })
    expect(accepted.stdout).toBe("Joined Beta as admin.\n")
  })
})
