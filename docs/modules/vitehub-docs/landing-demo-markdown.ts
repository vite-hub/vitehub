import { isLandingDemoName, landingDemos } from "../../app/utils/landing-demo";

export function expandLandingDemos(markdown: string): string {
  return markdown.replace(/^(::product-hero\{[^\n]*\}\r?\n)[ \t]+:landing-demo\{name="([\w-]+)"\}\r?\n(::[ \t]*$)/m, (hero, open: string, name: string, close: string) => {
    if (!isLandingDemoName(name)) return hero;
    if (name !== "sync" && name !== "device" && name !== "workflows") return `${open}${close}`;
    const { files } = landingDemos[name];
    const config = name === "device" ? landingDemos.device.config : undefined;
    const examples = config ? [
      ...files,
      { path: "nuxt.config.ts", code: config.nuxt },
      { path: "vite.config.ts", code: config.vite },
    ] : files;
    const blocks = examples.map(({ path, code }) => `\`\`\`${path.endsWith(".vue") ? "vue" : "ts"} [${path}]\n${code}\n\`\`\``);
    return `${open}${close}\n\n${blocks.join("\n\n")}`;
  });
}
