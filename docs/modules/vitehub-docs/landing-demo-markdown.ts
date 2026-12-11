import { isLandingDemoName, landingDemos } from "../../app/utils/landing-demo";

export function expandLandingDemos(markdown: string): string {
  return markdown.replace(/^(::product-hero\{[^\n]*\}\r?\n)[ \t]+:landing-demo\{name="([\w-]+)"\}\r?\n(::[ \t]*$)/m, (hero, open: string, name: string, close: string) => {
    if (!isLandingDemoName(name)) return hero;
    if (name !== "sync" && name !== "webhooks" && name !== "workflows" && name !== "gateways") return `${open}${close}`;
    const files = landingDemos[name].files.map(({ path, code }) => {
      const language = path === ".env" ? "bash" : path.endsWith(".vue") ? "vue" : "ts";
      return `\`\`\`${language} [${path}]\n${code}\n\`\`\``;
    });
    return `${open}${close}\n\n${files.join("\n\n")}`;
  });
}
