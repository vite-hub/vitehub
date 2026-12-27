import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { iconNamesIn, iconSourceFiles, usedIconCollection } from "../modules/vitehub-docs/used-icons";

const files = iconSourceFiles();

describe("icons bundled into the docs Worker", () => {
  it("reads a name in the class form and in the Iconify form", () => {
    expect(iconNamesIn(`icon: "i-simple-icons-nodedotjs", other: "simple-icons:github" i-lucide-x`, "simple-icons")).toEqual(["nodedotjs", "github"]);
  });

  it.each(["simple-icons", "vscode-icons"])("bundles only the %s icons that the sources name", (prefix) => {
    const collection = usedIconCollection(prefix, files);
    const names = Object.keys(collection.icons);
    expect(names).toContain(prefix === "simple-icons" ? "github" : "file-type-typescript");
    expect(names.length).toBeLessThan(200);
  });

  it("finds no icon name that is built at run time, because the scan cannot see one", () => {
    const built = /(?:simple-icons|vscode-icons)[:-](?:\$\{|["'`]\s*\+)/;
    expect(files.filter(file => !file.includes("/packages/codemods/") && built.test(readFileSync(file, "utf8")))).toEqual([]);
  });
});
