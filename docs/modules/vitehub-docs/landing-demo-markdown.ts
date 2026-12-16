import { langOfPath } from "../../app/utils/highlight-plain";
import { demoPanes, demoTabs, isLandingDemoName, landingDemos } from "../../app/utils/landing-demo";

function envExamples() {
  const { config, files } = landingDemos.env;
  return [
    ...(config ? [
      { path: "nuxt.config.ts", code: config.nuxt },
      { path: "vite.config.ts", code: config.vite },
    ] : []),
    {
      path: "src/app.ts",
      code: `import { usePublicEnv } from '#vitehub/env/public'

const { appName } = usePublicEnv()
document.title = appName`,
    },
    ...files,
  ];
}

export function expandLandingDemos(markdown: string): string {
  const heroBlock = /^(::product-hero\{[^\n]*\}\r?\n)(?:---[ \t]*\r?\n[\s\S]*?^---[ \t]*\r?\n)?((?:(?!::[ \t]*\r?$)[^\n]*\n)*?)[ \t]*:landing-demo\{name="([\w-]+)"\}\r?\n(::[ \t]*$)/m;
  return markdown.replace(heroBlock, (hero, fence: string, body: string, name: string, close: string) => {
    const open = fence + body;
    if (!isLandingDemoName(name)) return hero;
    if (name !== "env" && name !== "sync" && name !== "auth" && name !== "forms" && name !== "realtime" && name !== "email" && name !== "webhooks" && name !== "workflow" && name !== "gateways" && name !== "daemon" && name !== "forge" && name !== "browser" && name !== "schedule" && name !== "sandbox" && name !== "device" && name !== "rate-limit" && name !== "shell" && name !== "database") return `${open}${close}`;
    const spec = landingDemos[name];
    const files = name === "env" ? envExamples() : name === "database" ? demoPanes(demoTabs(spec).tabs) : [...spec.files];
    const config = name === "email" || name === "schedule" || name === "device" || name === "rate-limit" || name === "sync" ? landingDemos[name].config : undefined;
    if (config) files.push({ path: "nuxt.config.ts", code: config.nuxt }, { path: "vite.config.ts", code: config.vite });
    const blocks = files.map(({ path, code }) => {
      const language = path === ".env" ? "sh" : path.endsWith(".json") ? "json" : langOfPath(path) ?? "";
      return `\`\`\`${language} [${path}]\n${code}\n\`\`\``;
    });
    return `${open}${close}\n\n${blocks.join("\n\n")}`;
  });
}
