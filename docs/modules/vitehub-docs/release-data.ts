import { fileURLToPath } from "node:url";
import vitehub from "vite-hub/package.json" with { type: "json" };
import { compareSemverDesc, loadReleases, validateRelease } from "../../scripts/releases.mjs";

const checkedInReleases = loadReleases(fileURLToPath(new URL("../../releases/", import.meta.url)));
const releaseErrors = checkedInReleases.flatMap(release => validateRelease(release, release.file));
if (releaseErrors.length) {
  throw new Error(`Invalid release notes:\n${releaseErrors.join("\n")}`);
}

export const releases = checkedInReleases.filter(release => compareSemverDesc(release.version, `v${vitehub.version}`) >= 0);
