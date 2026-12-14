import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadReleases } from "../scripts/releases.mjs";
import { buildReleasesQuery, filterRelease, formatReleaseDate, parseReleasesQuery } from "../app/utils/releases-filter";
import type { ReleaseRecord } from "#vitehub-releases";

const releases = loadReleases(resolve(import.meta.dirname, "../releases")) as unknown as ReleaseRecord[];
const availablePrimitives = [...new Set(releases.flatMap(release => release.primitives))].sort();

describe("releases filter helpers", () => {
  it("parses and builds URL query parameters for primitives and breaking-only", () => {
    const parsed = parseReleasesQuery({ for: "database,kv,unknown", breaking: "1" }, availablePrimitives);
    expect(parsed).toEqual({ primitives: ["database", "kv"], breakingOnly: true });
    expect(buildReleasesQuery(parsed)).toEqual({ for: "database,kv", breaking: "1" });
    expect(buildReleasesQuery({ primitives: [], breakingOnly: false })).toEqual({});
  });

  it("accepts repeated for parameters", () => {
    const parsed = parseReleasesQuery({ for: ["database", "queue"] }, availablePrimitives);
    expect(parsed).toEqual({ primitives: ["database", "queue"], breakingOnly: false });
  });

  it("filters release entries by primitive and breaking-only mode", () => {
    const databaseRelease = releases.find(release => release.version === "v0.11.0")!;
    const dbOnly = filterRelease(databaseRelease, { primitives: ["database"], breakingOnly: false });
    expect(dbOnly.breaking.every(entry => entry.primitive === "database")).toBe(true);
    expect(dbOnly.sections.enhancements.every(entry => entry.scope === "database")).toBe(true);
    expect(dbOnly.example?.primitive).toBe("database");
    expect(filterRelease(databaseRelease, { primitives: ["kv"], breakingOnly: false }).example).toBeUndefined();
    expect(dbOnly.totalVisible).toBeGreaterThan(0);

    const dbBreaking = filterRelease(databaseRelease, { primitives: ["database"], breakingOnly: true });
    expect(dbBreaking.example).toBeUndefined();
    expect(dbBreaking.counts.enhancements).toBe(0);
    expect(dbBreaking.counts.fixes).toBe(0);
    expect(dbBreaking.counts.performance).toBe(0);
    expect(dbBreaking.counts.refactors).toBe(0);
    expect(dbBreaking.counts.breaking).toBe(dbOnly.counts.breaking);
  });

  it("formats ISO dates in UTC", () => {
    expect(formatReleaseDate("2026-12-10")).toBe("Dec 10, 2026");
  });

  it("shows migration instructions only for the selected primitives", () => {
    const release = releases.find(release => release.version === "v0.13.0")!;
    const auth = filterRelease(release, { primitives: ["auth"], breakingOnly: true });
    expect(auth.totalVisible).toBe(1);
    expect(auth.breaking[0]?.summary).toContain("duplicate role names");

    const db = filterRelease(release, { primitives: ["database"], breakingOnly: true });
    expect(db.breaking.map(entry => entry.summary)).toEqual([
      expect.stringContaining("Postgres"),
      expect.stringContaining("namespace"),
    ]);
    expect(filterRelease(release, { primitives: ["console"], breakingOnly: false }).example?.demo).toBe("retry");
    expect(db.example).toBeUndefined();
  });
});
