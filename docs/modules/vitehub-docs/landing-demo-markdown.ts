import { isLandingDemoName, landingDemos } from "../../app/utils/landing-demo";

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
  return markdown.replace(/^(::product-hero\{[^\n]*\}\r?\n)[ \t]+:landing-demo\{name="([\w-]+)"\}\r?\n(::[ \t]*$)/m, (hero, open: string, name: string, close: string) => {
    if (!isLandingDemoName(name)) return hero;
    const files = name === "env" ? envExamples() : name === "sync" || name === "workflows" ? landingDemos[name].files : [];
    if (!files.length) return `${open}${close}`;
    const blocks = files.map(({ path, code }) => `\`\`\`${path.endsWith(".vue") ? "vue" : "ts"} [${path}]\n${code}\n\`\`\``);
    return `${open}${close}\n\n${blocks.join("\n\n")}`;
  });
}
