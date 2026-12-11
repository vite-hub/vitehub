import { demoPanes, demoTabs, isLandingDemoName, landingDemos } from "../../app/utils/landing-demo";

export function expandLandingDemos(markdown: string): string {
  return markdown.replace(/^(::product-hero\{[^\n]*\}\r?\n)[ \t]+:landing-demo\{name="([\w-]+)"\}\r?\n(::[ \t]*$)/m, (hero, open: string, name: string, close: string) => {
    if (!isLandingDemoName(name)) return hero;
    if (name !== "sync" && name !== "workflows" && name !== "gateways" && name !== "database") return `${open}${close}`;
    const spec = landingDemos[name];
    const panes = name === "database" ? demoPanes(demoTabs(spec).tabs) : spec.files;
    const files = panes.map(({ path, code }) => `\`\`\`${path.endsWith(".vue") ? "vue" : "ts"} [${path}]\n${code}\n\`\`\``);
    return `${open}${close}\n\n${files.join("\n\n")}`;
  });
}
