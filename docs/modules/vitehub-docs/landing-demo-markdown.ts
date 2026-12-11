import { demoPanes, demoTabs, isLandingDemoName, landingDemos } from "../../app/utils/landing-demo";

export function expandLandingDemos(markdown: string): string {
  return markdown.replace(/^(::product-hero\{[^\n]*\}\r?\n)[ \t]+:landing-demo\{name="([\w-]+)"\}\r?\n(::[ \t]*$)/m, (hero, open: string, name: string, close: string) => {
    if (!isLandingDemoName(name)) return hero;
    if (name !== "sync" && name !== "rate-limit") return `${open}${close}`;
    const { tabs } = demoTabs(landingDemos[name]);
    const files = demoPanes(tabs).map(({ path, code }) => `\`\`\`${path.endsWith(".vue") ? "vue" : "ts"} [${path}]\n${code}\n\`\`\``);
    return `${open}${close}\n\n${files.join("\n\n")}`;
  });
}
