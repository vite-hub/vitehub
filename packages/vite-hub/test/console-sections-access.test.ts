import { signConsoleRequest } from "@vite-hub/internal/console-signature"
import { afterEach, describe, expect, it } from "vitest"

import { consoleStateKey } from "../src/console/internal.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleDefinitions } from "../src/console/runtime/server/definitions.ts"
import { listConsoleSections } from "../src/console/runtime/server/sections.get.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { requestEvent } from "./console-event.ts"
import { consoleAccess } from "./support/console-access.ts"
import { signedConsoleAccess } from "./support/console-signature.ts"

afterEach(() => {
  for (const key of [consoleStateKey, Symbol.for("vitehub.console.access")]) {
    Reflect.deleteProperty(globalThis, key)
  }
})

describe("Console section access metadata", () => {
  it.each([
    { sections: ["webhooks:personal"], personalOnly: true, personalReadOnly: false },
    { sections: ["webhooks:personal:read"], personalOnly: true, personalReadOnly: true },
    { sections: ["webhooks:read", "webhooks:personal"], personalOnly: false, personalReadOnly: false },
    { sections: ["webhooks:read"], personalOnly: false, personalReadOnly: true },
  ])("exposes only the granted webhook tabs with $sections", async ({ sections, personalOnly, personalReadOnly }) => {
    installConsoleAccess({ mode: "open", authorize: () => ({ sections }) })
    installConsoleSections("/app", ["webhooks"])
    installConsoleDefinitions("/app", { webhooks: { kind: "webhooks" } }, [{
      description: "Deliveries", icon: "i-vitehub-webhooks", id: "webhooks", label: "Webhooks", view: { kind: "webhooks", notice: "Deliveries" },
    }])
    const result = await listConsoleSections(await consoleAccess(requestEvent(new Request("https://app.example/_vitehub/api/sections"))))
    expect(result).toMatchObject({ sections: ["webhooks"], readOnly: ["webhooks"], contributions: [{ view: { personalOnly, personalReadOnly } }] })
  })

  it("preserves read-only grants", async () => {
    installConsoleAccess({ mode: "open", authorize: () => ({ sections: ["kv:read", "blob"] }) })
    installConsoleSections("/app", ["kv", "blob", "email"])

    const result = await listConsoleSections(await consoleAccess(requestEvent(new Request("https://app.example/_vitehub/api/sections"))))
    expect(result).toEqual({ readOnly: ["kv"], scoped: true, sections: ["kv", "blob"] })
  })

  it("reports every section read-only for a read-only Console caller", async () => {
    const signer = await signedConsoleAccess()
    try {
      installConsoleSections("/app", ["kv", "blob"])
      const url = "http://localhost/_vitehub/rpc/sections.list"
      const headers = await signConsoleRequest({ body: "{}", caller: { readOnly: true, team: { id: "team-1", role: "member" }, user: { id: "user-1" }, via: "console" }, key: signer.key, method: "POST", url })
      const result = await listConsoleSections(await consoleAccess(requestEvent(new Request(url, { body: "{}", headers, method: "POST" }))))
      expect(result).toEqual({ readOnly: ["kv", "blob"], sections: ["kv", "blob"] })
    }
    finally {
      signer.restore()
    }
  })
})
