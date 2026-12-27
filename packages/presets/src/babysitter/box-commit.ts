import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { promisify } from "node:util";
import type { SandboxSession } from "@vite-hub/sandbox";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";

/** Import committed Sandbox work before the host publishes it with host-owned credentials. */
export async function importSandboxCommit(session: SandboxSession, checkout: string, base: string, signal: AbortSignal): Promise<void> {
  const git = async (args: string[]) => {
    const result = await session.exec("git", args, { signal });
    if (!result.ok) throw presetsErrorDiagnostics.PRESETS_SANDBOX_COMMIT_EXPORT_FAILED({ stderr: result.stderr });
    return result.stdout.trim();
  };
  const head = await git(["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/.test(head)) throw presetsErrorDiagnostics.PRESETS_SANDBOX_COMMIT_MISSING();
  if (head === base) return;
  await git(["merge-base", "--is-ancestor", base, head]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:GH_|GITHUB_|GIT_)/i.test(key)));
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  const localGit = async (args: string[], environment = env) => (await promisify(execFile)("git", ["-C", checkout, "-c", "core.hooksPath=/dev/null", ...args], { env: environment, signal })).stdout.trim();
  // Probe only local objects. A new Sandbox commit must come from the bundle, even in a partial clone.
  const localOnly = { ...env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };
  const common = await localGit(["merge-base", head, "HEAD"], localOnly).catch(() => undefined);
  signal.throwIfAborted();
  if (common === head) {
    await localGit(["merge-base", "--is-ancestor", base, head], localOnly);
    if (await git(["rev-parse", "HEAD"]) !== head) throw presetsErrorDiagnostics.PRESETS_SANDBOX_HEAD_CHANGED();
    await localGit(["merge-base", "--is-ancestor", head, "HEAD"], localOnly);
    return;
  }
  const remoteBundle = posix.join(session.cwd, `.vitehub-repair-${randomUUID()}.bundle`);
  const temporary = await mkdtemp(join(tmpdir(), "vitehub-repair-bundle-"));
  try {
    await git(["bundle", "create", remoteBundle, "HEAD", `^${base}`]);
    const contents = await session.fs.readFile(remoteBundle, { signal });
    if (!contents) throw presetsErrorDiagnostics.PRESETS_SANDBOX_BUNDLE_MISSING();
    const bundle = join(temporary, "repair.bundle");
    await writeFile(bundle, contents);
    const previous = await localGit(["rev-parse", "HEAD"]);
    await localGit(["-c", "protocol.file.allow=always", "fetch", "--no-tags", "--", bundle, "HEAD"]);
    if (await localGit(["rev-parse", "FETCH_HEAD"]) !== head) throw presetsErrorDiagnostics.PRESETS_SANDBOX_HEAD_CHANGED();
    await localGit(["merge-base", "--is-ancestor", base, head]);
    if (await localGit(["merge-base", "--is-ancestor", head, previous]).then(() => true, () => false)) return;
    await localGit(["merge-base", "--is-ancestor", previous, head]);
    await localGit(["read-tree", "-u", "-m", previous, head]);
    await localGit(["update-ref", "HEAD", head, previous]);
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
    await session.fs.rm(remoteBundle, { signal }).catch(() => {});
  }
}
