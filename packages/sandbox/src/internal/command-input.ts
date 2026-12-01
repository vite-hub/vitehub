export async function writeCommandInput(stdin: WritableStream<Uint8Array>, input: Uint8Array) {
  const writer = stdin.getWriter();
  try {
    if (input.length) await writer.write(input);
    await writer.close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "EPIPE") throw error;
  } finally {
    writer.releaseLock();
  }
}
