import { github } from "@vite-hub/workspace"
import { normalizeWorkspaceSourcesMetadata } from "@vite-hub/workspace/source-metadata"
import fc from "fast-check"
import { expect, it } from "vitest"

import { withSourceSkills } from "../src/internal/source-skills.ts"
import { propertyRuns } from "../../internal/test-utils/property.ts"

function skillFingerprints(include: string[]) {
  const parent = github({ auth: false, cache: { maxAge: 3600 }, include, repo: "acme/portal" })
  return normalizeWorkspaceSourcesMetadata(withSourceSkills({ portal: { source: parent, materialize: "none" } }))
    .filter(source => source.key !== "portal")
    .map(source => source.source.fingerprint)
}

it("keeps Skill Source fingerprints stable only for unchanged parent filters (#6592)", () => {
  fc.assert(fc.property(fc.uniqueArray(fc.nat(), { minLength: 2, maxLength: 8 }), ([first, second, ...shared]) => {
    const common = shared.map(id => `docs/${id}/**`)
    const include = [...common, `.agents/skills/${first}/**`]
    const fingerprints = skillFingerprints(include)
    expect(fingerprints).toHaveLength(3)
    expect(skillFingerprints([...include])).toEqual(fingerprints)
    const changed = skillFingerprints([...common, `.agents/skills/${second}/**`])
    expect(changed).toHaveLength(3)
    for (const [index, fingerprint] of fingerprints.entries()) {
      expect(changed[index]).not.toEqual(fingerprint)
    }
  }), propertyRuns())
})
