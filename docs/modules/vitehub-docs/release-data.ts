import { fileURLToPath } from "node:url";
import { loadReleases, validateRelease } from "../../scripts/releases.mjs";

export const releases = loadReleases(fileURLToPath(new URL("../../releases/", import.meta.url)));
const releaseErrors = releases.flatMap(release => validateRelease(release, release.file));
if (releaseErrors.length) {
  throw new Error(`Invalid release notes:\n${releaseErrors.join("\n")}`);
}
