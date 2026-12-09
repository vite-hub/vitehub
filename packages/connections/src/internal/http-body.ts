const MAX_BODY_BYTES = 64 * 1024;

/**
 * Read a management request once, retaining at most 64 KiB for verification or JSON parsing.
 * No body is zero bytes; undefined means the stream exceeded the limit and was canceled.
 */
export async function readBodyBytes(request: Request): Promise<Uint8Array | undefined> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (value.byteLength > MAX_BODY_BYTES - size) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}
