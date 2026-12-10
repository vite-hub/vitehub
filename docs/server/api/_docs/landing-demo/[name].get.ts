import { HTTPError, defineHandler, getRouterParam, setResponseHeader } from "nitro/h3";
import { highlightLines } from "../../../../app/utils/highlight";
import { langOfPath } from "../../../../app/utils/highlight-plain";
import { demoPanes, demoTabs, isLandingDemoName, loadLandingDemo } from "../../../../app/utils/landing-demo/runtime";

export default defineHandler(async (event): Promise<Record<string, string[]>> => {
  const raw = getRouterParam(event, "name") ?? "";
  const name = raw.endsWith(".json") ? raw.slice(0, -5) : raw;
  if (!isLandingDemoName(name)) throw HTTPError.status(404, "Landing demo not found");

  const spec = await loadLandingDemo(name);
  const { tabs } = demoTabs(spec);
  const panes = demoPanes(tabs);
  const entries = await Promise.all(
    panes.map(async (pane) => [pane.id, await highlightLines(pane.code, langOfPath(pane.path))] as const),
  );
  setResponseHeader(event, "content-type", "application/json; charset=utf-8");
  setResponseHeader(event, "cache-control", "public, max-age=3600");
  return Object.fromEntries(entries);
});
