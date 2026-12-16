import { admin } from "better-auth/plugins"
import { afterEach, describe, expect, it } from "vitest"

import { defineAuth } from "../src/index.ts"
import { createAuthForRequest, resetAuth } from "../src/internal/server.ts"
import { openSignUps } from "./open-sign-ups.ts"

const origin = "https://app.example.com"

afterEach(() => resetAuth())

type Auth = ReturnType<typeof createAuthForRequest>

async function setup(options: { adminUserIds?: string[] } = {}) {
  const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true }, plugins: [admin({ adminUserIds: options.adminUserIds })] }), new Request(origin))
  await openSignUps(auth)
  const context = await auth.$context
  const create = async (email: string, role: string) => {
    const response = await auth.api.signUpEmail({ body: { email, name: email, password: "correct-horse-battery" } })
    await context.internalAdapter.updateUser(response.user.id, { role })
    const headers = (await auth.api.signInEmail({ body: { email, password: "correct-horse-battery" }, returnHeaders: true })).headers
    return { id: response.user.id, cookie: headers.getSetCookie().map(value => value.split(";")[0]).join("; ") }
  }
  return { auth, context, create }
}

async function post(auth: Auth, path: string, cookie: string, body: object): Promise<Response> {
  return await auth.handler(new Request(`${origin}/api/auth${path}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", cookie, origin },
    method: "POST",
  }))
}

describe("last admin", () => {
  it("refuses setRole and removeUser on the last admin", async () => {
    const { auth, context, create } = await setup()
    const owner = await create("owner@example.com", "admin")
    expect((await post(auth, "/admin/set-role", owner.cookie, { userId: owner.id, role: "user" })).status).toBe(400)
    expect((await post(auth, "/admin/update-user", owner.cookie, { userId: owner.id, data: { role: "user" } })).status).toBe(400)
    expect((await post(auth, "/admin/remove-user", owner.cookie, { userId: owner.id })).status).toBe(400)
    await expect(context.internalAdapter.deleteUser(owner.id)).rejects.toThrow(/last admin/)
    expect(Reflect.get((await context.internalAdapter.findUserById(owner.id))!, "role")).toBe("admin")
  })

  it("allows both once another admin exists", async () => {
    const { auth, context, create } = await setup()
    const owner = await create("owner@example.com", "admin")
    const other = await create("other@example.com", "admin")
    expect((await post(auth, "/admin/set-role", owner.cookie, { userId: other.id, role: "user" })).status).toBe(200)
    expect((await post(auth, "/admin/set-role", owner.cookie, { userId: other.id, role: "admin" })).status).toBe(200)
    expect((await post(auth, "/admin/remove-user", owner.cookie, { userId: other.id })).status).toBe(200)
    expect(await context.internalAdapter.findUserById(other.id)).toBeNull()
  })

  it("lets an admin keep the role when another role is added", async () => {
    const { auth, context, create } = await setup()
    const owner = await create("owner@example.com", "admin")
    expect((await post(auth, "/admin/set-role", owner.cookie, { userId: owner.id, role: "admin,user" })).status).toBe(200)
    expect(Reflect.get((await context.internalAdapter.findUserById(owner.id))!, "role")).toBe("admin,user")
  })

  it("lets a non-admin user be deleted", async () => {
    const { context, create } = await setup()
    await create("owner@example.com", "admin")
    const guest = await create("guest@example.com", "user")
    await context.internalAdapter.deleteUser(guest.id)
    expect(await context.internalAdapter.findUserById(guest.id)).toBeNull()
  })

  it("is off when adminUserIds names admins", async () => {
    const { context, create } = await setup({ adminUserIds: ["fixed"] })
    const owner = await create("owner@example.com", "admin")
    await context.internalAdapter.deleteUser(owner.id)
    expect(await context.internalAdapter.findUserById(owner.id)).toBeNull()
  })
})
