export const outputChangedMessage = "Dependency output directory changed during installation.";
export const yarnOutputInvalidMessage = "Yarn output directory must not be a symbolic link.";
export const yarnOutputChangedMessage = "Yarn output directory changed during installation.";

/** Moves the outputs described on stdin from the snapshot into each target cwd after checking its device and inode. */
export const publishOutputScript = `
  import { lstat, mkdir, rename, rm } from "node:fs/promises";
  import { join } from "node:path";
  let payload = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) payload += chunk;
  for (const { cwd, dev, ino, source, names, yarn } of JSON.parse(payload)) {
    try {
      process.chdir(cwd);
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) throw new Error(${JSON.stringify(outputChangedMessage)});
      throw error;
    }
    const info = await lstat(".", { bigint: true });
    if (String(info.dev) !== dev || String(info.ino) !== ino) throw new Error(${JSON.stringify(outputChangedMessage)});
    const present = await Promise.all(names.map(name => lstat(join(source, name)).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw error;
    })));
    if (yarn) {
      if (!present.some(Boolean) && !await lstat(".yarn").catch(error => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      })) continue;
      await mkdir(".yarn").catch(error => { if (error.code !== "EEXIST") throw error; });
      const expected = await lstat(".yarn", { bigint: true });
      if (!expected.isDirectory()) throw new Error(${JSON.stringify(yarnOutputInvalidMessage)});
      process.chdir(".yarn");
      const actual = await lstat(".", { bigint: true });
      if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error(${JSON.stringify(yarnOutputChangedMessage)});
    }
    for (const [index, name] of names.entries()) {
      await rm(name, { recursive: true, force: true });
      if (present[index]) await rename(join(source, name), name);
    }
  }
`;
