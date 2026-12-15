import { afterEach, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { createAttachmentList, useAgentAttachments } from "../src/composables/attachments.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("filters a standalone frame's attachments and releases only the removed previews", () => {
  const create = new Function(`return (${createAttachmentList.toString()})`)() as typeof createAttachmentList;
  vi.stubGlobal("crypto", {});
  vi.spyOn(Date, "now").mockReturnValue(100);
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const reasons: string[] = [];
  const list = create({
    accepts: (file) => file.type === "image/png",
    maxSize: 2,
    maxFiles: 2,
    onReject: (_, reason) => reasons.push(reason),
  });
  const image = new File(["a"], "same.png", { type: "image/png" });
  list.add([image, new File(["b"], "other.txt"), new File(["abc"], "big.png", { type: "image/png" }), image, image]);
  expect(reasons).toEqual(["type", "size", "count"]);
  const [first, second] = list.files.value;
  expect(first!.id).not.toBe(second!.id);
  list.remove(first!.id);
  expect(list.files.value).toEqual([second]);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(first!.previewUrl);
  list.clear();
  expect(revoke).toHaveBeenLastCalledWith(second!.previewUrl);
  expect(list.files.value).toEqual([]);
});

it("applies the file input accept rules and releases the remaining preview with the Vue scope", () => {
  const scope = effectScope();
  const reject = vi.fn();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const queue = scope.run(() => useAgentAttachments({ accept: "image/*", onReject: reject }))!;
  const text = new File(["a"], "note.txt", { type: "text/plain" });
  queue.add([text, new File(["a"], "ok.png", { type: "image/png" })]);
  expect(reject).toHaveBeenCalledWith(text, "type");
  const preview = queue.files.value[0]!.previewUrl;
  scope.stop();
  expect(revoke).toHaveBeenCalledExactlyOnceWith(preview);
  expect(queue.files.value).toHaveLength(0);
});
