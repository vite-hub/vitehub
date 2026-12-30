/* Reads Git batch output by byte length. An invalid reply leaves the caller to read each blob. */
import type { GitHubConflictGit } from "./conflicts.ts";

export const blobBatchSize = 16;

export async function readBlobBatch(git: GitHubConflictGit, specs: string[]) {
  if (!specs.length || specs.some(spec => /[\r\n]/.test(spec))) return;
  const output = await git.batch?.(specs);
  if (!output) return;
  const blobs: string[] = [];
  let offset = 0;
  for (const spec of specs) {
    const end = output.indexOf(10, offset);
    if (end < 0) return;
    const header = output.toString("utf8", offset, end);
    offset = end + 1;
    if (/^[a-f0-9]+$/.test(spec) && !header.startsWith(`${spec} blob `)) return;
    if (header === `${spec} missing`) {
      blobs.push("");
      continue;
    }
    const match = /^[a-f0-9]+ (\w+) (\d+)$/.exec(header);
    if (!match) return;
    const next = offset + Number(match[2]);
    if (output[next] !== 10) return;
    blobs.push(match[1] === "blob" ? output.toString("utf8", offset, next) : "");
    offset = next + 1;
  }
  return offset === output.length ? blobs : undefined;
}
