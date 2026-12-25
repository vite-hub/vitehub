import { FileDiff } from "@pierre/diffs";
import { FileTree } from "@pierre/trees";

export const counts = { cleaned: 0, clicks: 0, made: 0, opened: -1, parentRenders: 0, renders: 0, selected: -1, treesCleaned: 0, treesMade: 0 };

function watch(proto: Record<string, (...values: unknown[]) => unknown>, seen: string[], made: "made" | "treesMade", cleaned: "cleaned" | "treesCleaned", rendered?: "renders") {
  const known = new WeakSet<object>();
  for (const name of seen) {
    const original = proto[name]!;
    proto[name] = function (this: object, ...values) {
      if (rendered && name === "render") counts[rendered] += 1;
      if (!known.has(this)) counts[made] += 1;
      known.add(this);
      return original.apply(this, values);
    };
  }
  const cleanUp = proto.cleanUp!;
  proto.cleanUp = function (this: object, ...values) {
    if (known.has(this)) counts[cleaned] += 1;
    known.delete(this);
    return cleanUp.apply(this, values);
  };
}

watch(FileDiff.prototype as never, ["render"], "made", "cleaned", "renders");
watch(FileTree.prototype as never, ["render", "getItemHeight"], "treesMade", "treesCleaned");

export const paths = ["README.md", "package.json", "server/api/chat.post.ts", "server/api/health.get.ts", "src/app.ts", "src/pages/index.ts"];
const body = Array.from({ length: 1000 }, (_, line) => `-const before${line} = ${line}\n+const after${line} = ${line + 1}`).join("\n");
export const patchOf = (name: string) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,1000 +1,1000 @@\n${body}\n`;
type Entry = { basename: string };
export const sorts = [(left: Entry, right: Entry) => left.basename.localeCompare(right.basename), (left: Entry, right: Entry) => right.basename.localeCompare(left.basename)];
export const decorations = [() => ({ text: "old" }), () => ({ text: "new" })];
Object.assign(window, { counts });
