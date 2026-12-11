import { defineHandler, setResponseHeader } from "nitro/h3";
import { landingCode } from "../../../app/components/landing/content";
import { highlightLines } from "../../../app/utils/highlight";
import { langOfPath } from "../../../app/utils/highlight-plain";

export default defineHandler(async (event): Promise<Record<string, string[]>> => {
  const entries = await Promise.all(
    landingCode.map(async (file) => [file.path, await highlightLines(file.code, langOfPath(file.path))] as const),
  );
  setResponseHeader(event, "content-type", "application/json; charset=utf-8");
  setResponseHeader(event, "cache-control", "public, max-age=3600");
  return Object.fromEntries(entries);
});
