import fc from "fast-check"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { AuthContext } from "better-auth"

import { crossRealmValue, hostileJson, hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { deny, guest, type AbilityVerdict } from "../src/abilities.ts"
import { checkAbility } from "../src/ability-check.ts"
import { createAccessPolicyPlugin } from "../src/access-policy.ts"
import { readAdmins } from "../src/admins.ts"
import { createMembersGate, readMembers } from "../src/members.ts"

const emails = ["ada@acme.com", "bob@sub.acme.com", "eve@example.com", "ida@other.org"] as const
const domains = ["acme.com", "sub.acme.com", "example.com", "other.org", "com"] as const
const providers = ["github", "google"] as const
const accountIds = ["1", "2", "3"] as const
const orgs = ["acme", "umbrella"] as const

type Org = typeof orgs[number]
type OrgStatus = 200 | 404 | 503

interface Linked {
  providerId: typeof providers[number]
  accountId: typeof accountIds[number]
  token: boolean
  orgs: Record<Org, OrgStatus>
}

interface Person {
  email: typeof emails[number]
  emailVerified: boolean
  linked: Linked[]
}

type Entry =
  | { kind: "email", email: string }
  | { kind: "domain", domain: string }
  | { kind: "account", providerId: string, accountId: string }
  | { kind: "github-org", org: Org }

const entryArb: fc.Arbitrary<Entry> = fc.oneof(
  fc.constantFrom(...emails).map(email => ({ kind: "email" as const, email })),
  fc.constantFrom(...domains).map(domain => ({ kind: "domain" as const, domain })),
  fc.record({ providerId: fc.constantFrom(...providers), accountId: fc.constantFrom(...accountIds) }).map(account => ({ kind: "account" as const, ...account })),
  { weight: 3, arbitrary: fc.constantFrom(...orgs).map(org => ({ kind: "github-org" as const, org })) },
)

type Admin = { email: string } | { providerId: string, accountId: string }

const adminArb: fc.Arbitrary<Admin> = fc.oneof(
  fc.constantFrom(...emails).map(email => ({ email })),
  fc.record({ providerId: fc.constantFrom(...providers), accountId: fc.constantFrom(...accountIds) }),
)

const statusArb = fc.constantFrom<OrgStatus>(200, 404, 503)

const linkedArb: fc.Arbitrary<Linked> = fc.record({
  providerId: fc.constantFrom("github", "github", "google"),
  accountId: fc.constantFrom(...accountIds),
  token: fc.constantFrom(true, true, false),
  orgs: fc.record({ acme: statusArb, umbrella: statusArb }),
})

const personArb: fc.Arbitrary<Person> = fc.record({
  email: fc.constantFrom(...emails),
  emailVerified: fc.boolean(),
  linked: fc.uniqueArray(linkedArb, { maxLength: 3, selector: account => `${account.providerId}:${account.accountId}` }),
})

function write(entry: Entry): string {
  switch (entry.kind) {
    case "email": return entry.email
    case "domain": return `@${entry.domain}`
    case "account": return `${entry.providerId}:${entry.accountId}`
    case "github-org": return `github-org:${entry.org}`
  }
}

function writeAdmin(admin: Admin): string {
  return "email" in admin ? admin.email : `${admin.providerId}:${admin.accountId}`
}

type Answer = "member" | "AUTH_NOT_MEMBER" | "AUTH_GITHUB_UNAVAILABLE"

function expected(entries: readonly Entry[], admins: readonly Admin[], person: Person): Answer {
  const emailListed = person.emailVerified && (
    entries.some(entry => (entry.kind === "email" && entry.email === person.email) || (entry.kind === "domain" && person.email.split("@")[1] === entry.domain))
    || admins.some(admin => "email" in admin && admin.email === person.email))
  const accountListed = person.linked.some(account => [...entries, ...admins].some(entry =>
    "providerId" in entry && entry.providerId === account.providerId && entry.accountId === account.accountId))
  const listedOrgs = entries.flatMap(entry => entry.kind === "github-org" ? [entry.org] : [])
  const answers = person.linked.filter(account => account.providerId === "github" && account.token)
    .flatMap(account => listedOrgs.map(org => account.orgs[org]))
  if (emailListed || accountListed || answers.includes(200)) return "member"
  return answers.includes(503) ? "AUTH_GITHUB_UNAVAILABLE" : "AUTH_NOT_MEMBER"
}

let run = 0
const tokens = new Map<string, Linked>()

function stubGitHub() {
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const org = /^\/user\/memberships\/orgs\/(.+)$/.exec(url.pathname)?.[1]
    const authorization = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("authorization") ?? ""
    const account = tokens.get(authorization.replace(/^(?:Bearer|token)\s+/i, ""))
    const status = account && org && (orgs as readonly string[]).includes(org) ? account.orgs[org as Org] : 404
    return status === 200 ? Response.json({ state: "active" }) : new Response(null, { status })
  })
}

function contextFor(person: Person): AuthContext {
  run += 1
  const accounts = person.linked.map((account, index) => {
    const token = account.token ? `gho_${run}_${index}` : null
    if (token) tokens.set(token, account)
    return { providerId: account.providerId, accountId: account.accountId, accessToken: token, userId: "user" }
  })
  const context = { options: {}, internalAdapter: { findAccounts: async () => accounts } }
  return context as unknown as AuthContext
}

function userOf(person: Person) {
  return { id: "user", email: person.email, emailVerified: person.emailVerified }
}

function gateOf(entries: readonly Entry[], admins: readonly Admin[]) {
  vi.stubEnv("VITEHUB_MEMBERS", entries.map(write).join(","))
  vi.stubEnv("VITEHUB_ADMINS", admins.map(writeAdmin).join(","))
  return createMembersGate(readMembers(), readAdmins(), [])
}

async function answer(entries: readonly Entry[], admins: readonly Admin[], person: Person): Promise<Answer> {
  const [error] = await gateOf(entries, admins).check(contextFor(person), userOf(person))
  return error ? error.code : "member"
}

function insertAt<T>(list: readonly T[], item: T, index: number): T[] {
  const at = index % (list.length + 1)
  return [...list.slice(0, at), item, ...list.slice(at)]
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  tokens.clear()
})

const entriesArb = fc.array(entryArb, { minLength: 1, maxLength: 6 })
const adminsArb = fc.array(adminArb, { maxLength: 2 })

describe("VITEHUB_MEMBERS grants", () => {
  it("lets in exactly the people that the docs table names", async () => {
    stubGitHub()
    await fc.assert(fc.asyncProperty(entriesArb, adminsArb, personArb, async (entries, admins, person) => {
      expect(await answer(entries, admins, person)).toBe(expected(entries, admins, person))
    }), propertyRuns())
  })

  it("never removes access when an entry is added", async () => {
    stubGitHub()
    await fc.assert(fc.asyncProperty(entriesArb, adminsArb, personArb, entryArb, fc.nat(), async (entries, admins, person, added, index) => {
      const before = await answer(entries, admins, person)
      const after = await answer(insertAt(entries, added, index), admins, person)
      if (before === "member") expect(after).toBe("member")
    }), propertyRuns())
  })

  it("gives the same answer for any order of entries and linked accounts", async () => {
    stubGitHub()
    await fc.assert(fc.asyncProperty(
      entriesArb.chain(entries => fc.tuple(fc.constant(entries), fc.shuffledSubarray(entries, { minLength: entries.length }))),
      adminsArb,
      personArb.chain(person => fc.tuple(fc.constant(person), fc.shuffledSubarray(person.linked, { minLength: person.linked.length }))),
      async ([entries, shuffled], admins, [person, linked]) => {
        expect(await answer(shuffled, admins, { ...person, linked })).toBe(await answer(entries, admins, person))
      },
    ), propertyRuns())
  })

  it("fails the whole list when one entry is malformed", () => {
    const malformed = fc.oneof(
      fc.constantFrom("github:octocat", "email:ada@acme.com", "credential:ada@acme.com", "@", "@a@b.com", "a@b@c.com", "acme", ":1", "github:", "github-org:", " : "),
      fc.string({ maxLength: 12 }).filter(value => !value.includes(",") && value.trim() !== "" && !value.includes("@") && !value.includes(":")),
    )
    fc.assert(fc.property(fc.array(entryArb, { maxLength: 4 }), malformed, fc.nat(), (entries, bad, index) => {
      vi.stubEnv("VITEHUB_MEMBERS", insertAt(entries.map(write), bad, index).join(","))
      expect(() => readMembers()).toThrow(expect.objectContaining({ code: "AUTH_MEMBERS_ENTRY_INVALID" }))
    }), propertyRuns())
  })

  it("reads any text as no list, a list that writes back the same, or the entry error", () => {
    fc.assert(fc.property(fc.array(fc.oneof(hostileKey, fc.string({ maxLength: 16 })), { maxLength: 4 }), (parts) => {
      vi.stubEnv("VITEHUB_MEMBERS", parts.join(","))
      let entries
      try {
        entries = readMembers()
      }
      catch (error) {
        expect(error).toMatchObject({ code: "AUTH_MEMBERS_ENTRY_INVALID" })
        return
      }
      const written = createMembersGate(entries, [], []).entries
      vi.stubEnv("VITEHUB_MEMBERS", written.join(","))
      expect(createMembersGate(readMembers(), [], []).entries).toEqual(written)
    }), propertyRuns())
  })
})

const verdictArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(true),
  fc.constantFrom(false, "true", 1, null, undefined, [true], { allow: true }, Object(true), Symbol("true")),
  hostileJson,
  crossRealmValue,
)

describe("access.policy with VITEHUB_MEMBERS", () => {
  it("allows only when the members list allows and allow returns true", async () => {
    stubGitHub()
    await fc.assert(fc.asyncProperty(fc.option(entriesArb, { nil: undefined }), personArb, verdictArb, async (entries, person, verdict) => {
      const plugin = createAccessPolicyPlugin({
        members: entries && gateOf(entries, []),
        policy: { allow: async () => verdict as boolean, recheck: "0s" },
      })
      plugin.init?.(contextFor(person))
      const members = entries ? expected(entries, [], person) : "member"
      const allowed = plugin.allows({ ...userOf(person), name: "", image: null, createdAt: new Date(0), updatedAt: new Date(0) }, `session:${run}`)
      if (members === "AUTH_GITHUB_UNAVAILABLE") await expect(allowed).rejects.toMatchObject({ statusCode: 503 })
      else expect(await allowed).toBe(members === "member" && verdict === true)
    }), propertyRuns())
  })
})

const statuses = [400, 401, 402, 403, 404, 405, 409, 410, 422, 423, 429, 451] as const

const ruleVerdictArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(true),
  fc.constant(false),
  fc.string({ maxLength: 8 }),
  fc.tuple(fc.string({ maxLength: 8 }), fc.constantFrom(...statuses), hostileJson).map(([code, status, details]) => deny(code, { status, details })),
  fc.tuple(fc.string({ maxLength: 8 }), fc.oneof(fc.integer(), fc.double(), fc.constantFrom(undefined, null, "403"))).map(([code, status]) => deny(code, { status: status as never })),
  fc.constantFrom(1, "true", [true], Object(true), { status: 200 }, { [Symbol.for("vitehub.auth.denial")]: true, status: 200, code: "forged" }),
  hostileJson,
  crossRealmValue,
)

describe("ability verdicts", () => {
  it("allow only on true, and refuse with a 4xx status otherwise", () => {
    const user = fc.option(fc.record({ id: fc.string() }), { nil: null })
    const guestMark = fc.constantFrom<"guest()" | "none" | "fake">("guest()", "none", "fake")
    fc.assert(fc.property(ruleVerdictArb, user, guestMark, fc.array(hostileJson, { maxLength: 2 }), (verdict, signedIn, mark, args) => {
      let calls = 0
      const plain = (): AbilityVerdict => {
        calls += 1
        return verdict as AbilityVerdict
      }
      const rule = mark === "guest()" ? guest(plain) : mark === "fake" ? Object.assign(() => plain(), { guest: "true" }) : plain
      const refusal = checkAbility({ rule }, signedIn, "rule", args)
      if (!signedIn && mark !== "guest()") {
        expect(refusal).toEqual({ status: 401, code: "signed-out" })
        expect(calls).toBe(0)
        return
      }
      if (verdict === true) {
        expect(refusal).toBeNull()
        return
      }
      expect(refusal).not.toBeNull()
      expect(Number.isInteger(refusal?.status) && refusal!.status >= 400 && refusal!.status < 500).toBe(true)
    }), propertyRuns())
  })

  it("find no rule for a name the rules do not own", () => {
    fc.assert(fc.property(hostileKey.filter(name => name !== "rule"), (name) => {
      expect(() => checkAbility({ rule: () => true }, { id: "user" }, name, [])).toThrow(expect.objectContaining({ code: "AUTH_R0020" }))
    }), propertyRuns())
  })
})
