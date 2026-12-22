import { getSingularPatch } from "@pierre/diffs";
import { describe, expect, it } from "vitest";

import { hasLine, planReviewDiff, splitHunks } from "../registry/review-diff/plan.ts";
import type { ReviewDiffSection } from "../registry/review-diff/plan.ts";
import type { ReviewDiffFile, ReviewDiffGroup } from "../registry/review-diff/types.ts";

const files: ReviewDiffFile[] = [
  { path: "src/a.ts", status: "modified", patch: "@@ -1,2 +1,2 @@\n one\n-two\n+2\n@@ -10,2 +10,3 @@ function ten() {\n ten\n+eleven\n twelve\n@@ -20 +21 @@\n-old\n+new\n\\ No newline at end of file\n" },
  { path: "src/new.ts", status: "added", patch: "@@ -0,0 +1,2 @@\n+first\n+second" },
  { path: "src/moved.ts", previousPath: "src/old.ts", status: "renamed", patch: "@@ -3 +3 @@\n-before\n+after" },
  { path: "logo.png", status: "modified" },
];

function shown(sections: ReviewDiffSection[]): string[] {
  return sections.flatMap((section) => section.parts.flatMap((part) => (part.patch ? part.hunks.map((index) => `${part.file.path}#${index}`) : [part.file.path]))).sort();
}

const everything = ["logo.png", "src/a.ts#0", "src/a.ts#1", "src/a.ts#2", "src/moved.ts#0", "src/new.ts#0"];

describe("planReviewDiff", () => {
  it("lists the files in the given order when there are no groups", () => {
    const sections = planReviewDiff(files, undefined, "Other changes");
    expect(sections).toHaveLength(1);
    expect(sections[0]!.group).toBeUndefined();
    expect(sections[0]!.parts.map((part) => [part.file.path, part.additions, part.deletions])).toEqual([["src/a.ts", 3, 2], ["src/new.ts", 2, 0], ["src/moved.ts", 1, 1], ["logo.png", 0, 0]]);
    expect(sections[0]!.parts[3]!.patch).toBeUndefined();
    expect(shown(sections)).toEqual(everything);
  });

  it("builds a patch that Pierre parses for the hunks of a group", () => {
    const [first, other] = planReviewDiff(files, [{ id: "g", title: "Group", files: [{ path: "src/a.ts", hunks: [2, 0] }] }], "Other changes");
    const part = first!.parts[0]!;
    expect(part.hunks).toEqual([0, 2]);
    expect([part.additions, part.deletions]).toEqual([2, 2]);
    const parsed = getSingularPatch(part.patch!);
    expect(parsed.name).toBe("src/a.ts");
    expect(parsed.hunks.map((hunk) => [hunk.deletionStart, hunk.additionStart])).toEqual([[1, 1], [20, 21]]);
    expect(hasLine(part, "additions", 21)).toBe(true);
    expect(hasLine(part, "additions", 11)).toBe(false);
    expect(hasLine(part, "deletions", 2)).toBe(true);
    expect(other!.group).toMatchObject({ id: "other", title: "Other changes" });
    expect(getSingularPatch(other!.parts[0]!.patch!).hunks.map((hunk) => hunk.additionStart)).toEqual([10]);
  });

  it("writes the headers of added, removed, and renamed files", () => {
    const removed = { path: "src/gone.ts", status: "removed", patch: "@@ -1 +0,0 @@\n-bye" };
    const [section] = planReviewDiff([...files, removed], undefined, "Other changes");
    const patches = section!.parts.map((part) => part.patch);
    expect(patches[1]).toContain("--- /dev/null\n+++ b/src/new.ts\n");
    expect(patches[2]).toContain("diff --git a/src/old.ts b/src/moved.ts\n--- a/src/old.ts\n+++ b/src/moved.ts\n");
    expect(patches[4]).toContain("--- a/src/gone.ts\n+++ /dev/null\n");
    expect(patches.slice(0, 3).concat(patches[4]).map((patch) => getSingularPatch(patch!).name)).toEqual(["src/a.ts", "src/new.ts", "src/moved.ts", "src/gone.ts"]);
  });

  it("drops the file headers that a patch already has", () => {
    expect(splitHunks("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n")).toEqual(["@@ -1 +1 @@\n-a\n+b"]);
  });

  const cases: Record<string, ReviewDiffGroup[]> = {
    "no entries": [],
    "a partial order": [{ id: "a", title: "A", files: [{ path: "src/a.ts", hunks: [1] }] }],
    "a full order": [{ id: "a", title: "A", files: [{ path: "src/a.ts" }, { path: "logo.png" }] }, { id: "b", title: "B", files: [{ path: "src/new.ts", hunks: [0] }, { path: "src/moved.ts" }] }],
    "invalid entries": [{ id: "a", title: "A", files: [{ path: "missing.ts" }, { path: "src/a.ts", hunks: [7, -1, 1.5] }, { path: "logo.png", hunks: [0] }] }],
    "repeated hunks": [
      { id: "a", title: "A", files: [{ path: "src/a.ts", hunks: [1, 1] }, { path: "src/a.ts", hunks: [1, 2] }, { path: "logo.png" }] },
      { id: "b", title: "B", files: [{ path: "src/a.ts" }, { path: "src/a.ts", hunks: [2] }, { path: "logo.png" }, { path: "src/new.ts" }] },
    ],
  };

  it.each(Object.entries(cases))("shows every file and every hunk one time with %s", (_name, groups) => {
    const sections = planReviewDiff(files, groups, "Other changes");
    expect(shown(sections)).toEqual(everything);
    expect(sections.slice(0, groups.length).map((section) => section.group)).toEqual(groups);
    expect(sections.slice(groups.length).map((section) => section.group?.title)).toEqual(sections.length > groups.length ? ["Other changes"] : []);
  });

  it("shows a repeated hunk only in the first group that cites it", () => {
    const sections = planReviewDiff(files, cases["repeated hunks"], "Rest");
    expect(sections.map((section) => section.parts.map((part) => part.key))).toEqual([
      ["src/a.ts:1", "src/a.ts:2", "logo.png"],
      ["src/a.ts:0", "src/new.ts:0"],
      ["src/moved.ts:0"],
    ]);
    expect(sections[2]!.group).toEqual({ id: "other", title: "Rest", files: [{ path: "src/moved.ts", hunks: [0] }] });
  });
});
