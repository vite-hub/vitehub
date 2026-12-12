import { langOfPath } from "../../app/utils/highlight-plain";
import { demoPanes, demoTabs, isLandingDemoName, landingDemos } from "../../app/utils/landing-demo";

export function expandLandingDemos(markdown: string): string {
  return markdown.replace(/^(::product-hero\{[^\n]*\}\r?\n)[ \t]+:landing-demo\{name="([\w-]+)"\}\r?\n(::[ \t]*$)/m, (hero, open: string, name: string, close: string) => {
    if (!isLandingDemoName(name)) return hero;
    if (name !== "sync" && name !== "realtime" && name !== "email" && name !== "workflows" && name !== "gateways" && name !== "daemon" && name !== "forge" && name !== "schedule" && name !== "database") return `${open}${close}`;
    const spec = landingDemos[name];
    const files = name === "database" ? demoPanes(demoTabs(spec).tabs) : [...spec.files];
    const config = name === "email" || name === "schedule" ? spec.config : undefined;
    if (config) files.push({ path: "nuxt.config.ts", code: config.nuxt }, { path: "vite.config.ts", code: config.vite });
    const blocks = files.map(({ path, code }) => {
      const language = path === ".env" ? "sh" : langOfPath(path) ?? "";
      return `\`\`\`${language} [${path}]\n${code}\n\`\`\``;
    });
    return `${open}${close}\n\n${blocks.join("\n\n")}`;
  });
}
