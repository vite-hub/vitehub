import { describe, expect, it, vi } from "vitest";
import { createCommentAttachments, type CommentAttachmentsHost } from "../src/internal/comment-attachments-core.ts";

const file = (name: string) => new File(["x"], name);

function setup(given: Partial<CommentAttachmentsHost> = {}) {
  const upload = vi.fn(async (files: File[]) => files.map(entry => `key-${entry.name}`));
  const host: CommentAttachmentsHost = { outboxEnabled: () => false, queueFiles: () => false, supportsAttachments: () => undefined, upload: () => upload, ...given };
  return { attach: createCommentAttachments(host), upload };
}

describe("comment attachments core", () => {
  it("picks upload before queue, and none when the transport takes no attachments", () => {
    expect(setup().attach.mode()).toBe("upload");
    expect(setup({ outboxEnabled: () => true, queueFiles: () => true }).attach.mode()).toBe("upload");
    expect(setup({ outboxEnabled: () => true, queueFiles: () => true, upload: () => undefined }).attach.mode()).toBe("queue");
    expect(setup({ outboxEnabled: () => true, upload: () => undefined }).attach.mode()).toBeUndefined();
    expect(setup({ upload: () => undefined }).attach.mode()).toBeUndefined();
    const refused = setup({ supportsAttachments: () => false });
    expect(refused.attach.mode()).toBeUndefined();
    expect(refused.attach.enabled()).toBe(false);
  });

  it("reads the host again at each call", () => {
    let on = false;
    const { attach } = setup({ outboxEnabled: () => on, queueFiles: () => true, upload: () => undefined });
    expect(attach.enabled()).toBe(false);
    on = true;
    expect(attach.enabled()).toBe(true);
  });

  it("queues files only with an outbox, and waits for prepare when upload has files to send", () => {
    const files = [file("a.png")];
    expect(setup().attach.queued(files)).toBeUndefined();
    expect(setup({ outboxEnabled: () => true }).attach.queued(files)).toBeUndefined();
    expect(setup({ outboxEnabled: () => true }).attach.queued([])).toEqual([]);
    expect(setup({ outboxEnabled: () => true, queueFiles: () => true, upload: () => undefined }).attach.queued(files)).toBe(files);
    expect(setup({ outboxEnabled: () => true, upload: () => undefined }).attach.queued(files)).toEqual([]);
  });

  it("uploads in upload mode and sends the files themselves in queue mode", async () => {
    const files = [file("a.png")];
    const uploading = setup();
    expect(await uploading.attach.prepare(files)).toEqual({ attachments: ["key-a.png"], files: [] });
    expect(await uploading.attach.prepare([])).toEqual({ attachments: [], files: [] });
    expect(uploading.upload).toHaveBeenCalledOnce();
    const queueing = setup({ outboxEnabled: () => true, queueFiles: () => true, upload: () => undefined });
    expect(await queueing.attach.prepare(files)).toEqual({ attachments: [], files });
  });
});
