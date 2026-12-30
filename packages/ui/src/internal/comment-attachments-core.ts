/** Sends files and gives the keys that the comment holds. */
export type CommentUpload = (files: File[]) => Promise<string[]>;

export interface CommentAttachmentsHost {
  /** `false` when the transport takes no attachments. */
  supportsAttachments: () => boolean | undefined;
  upload: () => CommentUpload | undefined;
  outboxEnabled: () => boolean;
  /** Keep the files in the outbox when there is no `upload`. */
  queueFiles: () => boolean;
}

export type CommentAttachmentsMode = "upload" | "queue" | undefined;

/**
 * Where the files of a comment go, without a framework: `upload` sends them first and the comment holds their keys,
 * `queue` keeps them in the outbox with the comment, and without either the box takes no files. The host gives the
 * inputs as getters, so a framework that tracks the reads of a getter, such as a Vue `computed`, tracks them through
 * `mode()`. The core keeps no state.
 */
export function createCommentAttachments(host: CommentAttachmentsHost) {
  const mode = (): CommentAttachmentsMode => {
    if (host.supportsAttachments() === false) return undefined;
    if (host.upload()) return "upload";
    if (host.outboxEnabled() && host.queueFiles()) return "queue";
  };

  return {
    mode,
    enabled: () => mode() !== undefined,
    queued(files: File[]): File[] | undefined {
      if (!host.outboxEnabled() || (mode() === "upload" && files.length > 0)) return undefined;
      return mode() === "queue" ? files : [];
    },
    async prepare(files: File[]) {
      const upload = host.upload();
      return {
        files: mode() === "queue" ? files : [],
        attachments: mode() === "upload" && files.length > 0 && upload ? await upload(files) : [],
      };
    },
  };
}

export type CommentAttachments = ReturnType<typeof createCommentAttachments>;
