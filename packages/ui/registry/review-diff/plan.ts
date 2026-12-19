import type { ReviewDiffFile, ReviewDiffGroup } from "./types.ts";

export interface ReviewDiffLines {
  additionStart: number;
  additionCount: number;
  deletionStart: number;
  deletionCount: number;
}

export interface ReviewDiffPart {
  key: string;
  file: ReviewDiffFile;
  hunks: readonly number[];
  lines: readonly ReviewDiffLines[];
  patch?: string;
  additions: number;
  deletions: number;
}

export interface ReviewDiffSection {
  group?: ReviewDiffGroup;
  parts: ReviewDiffPart[];
}

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function splitHunks(patch = ""): string[] {
  const hunks: string[] = [];
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    if (hunkHeader.test(line)) hunks.push(line);
    else if (hunks.length) hunks[hunks.length - 1] += `\n${line}`;
  }
  return hunks;
}

function linesOf(hunk: string): ReviewDiffLines {
  const [, deletionStart, deletionCount = "1", additionStart, additionCount = "1"] = hunkHeader.exec(hunk) ?? [];
  return { additionStart: Number(additionStart), additionCount: Number(additionCount), deletionStart: Number(deletionStart), deletionCount: Number(deletionCount) };
}

function count(hunks: string[], sign: string): number {
  return hunks.flatMap((hunk) => hunk.split("\n").slice(1)).filter((line) => line.startsWith(sign)).length;
}

function patchOf(file: ReviewDiffFile, hunks: string[]): string {
  const previous = file.previousPath ?? file.path;
  const from = file.status === "added" ? "/dev/null" : `a/${previous}`;
  const to = file.status === "removed" ? "/dev/null" : `b/${file.path}`;
  return `diff --git a/${previous} b/${file.path}\n--- ${from}\n+++ ${to}\n${hunks.join("\n")}\n`;
}

export function hasLine(part: ReviewDiffPart, side: "additions" | "deletions" | undefined, line: number): boolean {
  return part.lines.some((lines) => side === "deletions"
    ? line >= lines.deletionStart && line < lines.deletionStart + lines.deletionCount
    : line >= lines.additionStart && line < lines.additionStart + lines.additionCount);
}

export function planReviewDiff(files: readonly ReviewDiffFile[], groups: readonly ReviewDiffGroup[] | undefined, otherLabel: string): ReviewDiffSection[] {
  const sources = new Map(files.map((file) => [file.path, { file, hunks: splitHunks(file.patch), shown: new Set<number>(), listed: false }]));

  function take(path: string, wanted?: readonly number[]): ReviewDiffPart[] {
    const source = sources.get(path);
    if (!source) return [];
    const { file, hunks, shown } = source;
    if (!hunks.length) {
      if (wanted || source.listed) return [];
      source.listed = true;
      return [{ key: path, file, hunks: [], lines: [], additions: 0, deletions: 0 }];
    }
    const indexes = [...new Set(wanted ?? hunks.keys())].filter((index) => index in hunks && !shown.has(index)).sort((a, b) => a - b);
    if (!indexes.length) return [];
    for (const index of indexes) shown.add(index);
    const picked = indexes.map((index) => hunks[index]!);
    return [{ key: `${path}:${indexes.join(",")}`, file, hunks: indexes, lines: picked.map(linesOf), patch: patchOf(file, picked), additions: count(picked, "+"), deletions: count(picked, "-") }];
  }

  if (!groups) return [{ parts: files.flatMap((file) => take(file.path)) }];
  const sections: ReviewDiffSection[] = groups.map((group) => ({ group, parts: group.files.flatMap((entry) => take(entry.path, entry.hunks)) }));
  const rest = files.flatMap((file) => take(file.path));
  if (rest.length) sections.push({ group: { id: "other", title: otherLabel, files: rest.map((part) => (part.patch ? { path: part.file.path, hunks: part.hunks } : { path: part.file.path })) }, parts: rest });
  return sections;
}
