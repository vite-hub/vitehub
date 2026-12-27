import type { CommentThread } from "@vite-hub/comments/client";
import { describe, expect, it } from "vitest";
import { commentPanelGroups } from "../src/internal/comment-panel-core.ts";

const thread = (id: string, group?: string) => ({ id, subject: { id: group ?? "", kind: "page" } }) as CommentThread;

describe("commentPanelGroups", () => {
  it("returns an empty array for empty input", () => {
    expect(commentPanelGroups([])).toEqual([]);
    expect(commentPanelGroups([], () => "Header")).toEqual([]);
  });

  it("puts the ungrouped bucket first and preserves first-seen order for named groups including empty string", () => {
    const rows = [
      thread("t1", "Beta"),
      thread("t2", ""),
      thread("t3", "Alpha"),
      thread("t4"),
      thread("t5", "Beta"),
      thread("t6"),
      thread("t7", ""),
    ];
    const groups = commentPanelGroups(rows, (row) => (row.id === "t4" || row.id === "t6" ? undefined : row.subject.id));
    expect(groups.map((group) => [group.label, group.threads.map((item) => item.id)])).toEqual([
      [undefined, ["t4", "t6"]],
      ["Beta", ["t1", "t5"]],
      ["", ["t2", "t7"]],
      ["Alpha", ["t3"]],
    ]);
  });

  it("omits the ungrouped bucket when every thread has a label", () => {
    const rows = [thread("t1", "Second"), thread("t2", "First"), thread("t3", "Second")];
    const groups = commentPanelGroups(rows, (row) => row.subject.id);
    expect(groups.map((group) => [group.label, group.threads.map((item) => item.id)])).toEqual([
      ["Second", ["t1", "t3"]],
      ["First", ["t2"]],
    ]);
  });

  it("puts all rows into one ungrouped bucket when no group function is passed", () => {
    const rows = [thread("t1"), thread("t2")];
    const groups = commentPanelGroups(rows);
    expect(groups).toEqual([{ label: undefined, threads: rows }]);
  });
});
