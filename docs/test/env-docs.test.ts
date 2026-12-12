import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  createSourceFile,
  forEachChild,
  isCallExpression,
  isIdentifier,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isStringLiteralLike,
  type CallExpression,
  type Node,
  ScriptKind,
  ScriptTarget,
} from "typescript";
import { describe, expect, it } from "vitest";

import { toRawMarkdown } from "../../packages/docs/src/raw";
import { frameworkView } from "../../packages/docs/src/runnable/build";
import envLandingDemo from "../app/utils/landing-demo/specs/env";
import { expandLandingDemos } from "../modules/vitehub-docs/landing-demo-markdown";

const docsRoot = resolve(import.meta.dirname, "..");
const canonicalPages = [
  "content/docs/env/index.md",
  "content/docs/env/get-started.md",
  "content/docs/env/configure.md",
  "content/docs/env/server-api.md",
  "content/docs/reference/config-options.md",
] as const;

it("keeps the Env configs and browser and server examples in plain Markdown", async () => {
  const page = await readFile(resolve(docsRoot, canonicalPages[0]), "utf8");
  const raw = toRawMarkdown(expandLandingDemos(page));
  expect(raw).toContain(`\`\`\`ts [nuxt.config.ts]\n${envLandingDemo.config!.nuxt}\n\`\`\``);
  expect(raw).toContain(`\`\`\`ts [vite.config.ts]\n${envLandingDemo.config!.vite}\n\`\`\``);
  expect(raw).toContain("```ts [src/app.ts]\nimport { usePublicEnv } from '#vitehub/env/public'");
  for (const { path, code } of envLandingDemo.files) {
    expect(raw).toContain(`\`\`\`ts [${path}]\n${code}\n\`\`\``);
  }
});

function typescriptExamples(markdown: string) {
  return [...markdown.matchAll(/^```(?:ts|typescript)(?: \[[^\]]+\])?\n([\s\S]*?)^```$/gm)].map(
    ([, source]) => source!,
  );
}

function propertyName(node: Node) {
  if (isIdentifier(node) || isStringLiteralLike(node)) return node.text;
}

function declarationSection(call: CallExpression) {
  for (let node: Node | undefined = call.parent; node; node = node.parent) {
    if (!isPropertyAssignment(node)) continue;
    const name = propertyName(node.name);
    if (name !== "public" && name !== "define" && name !== "server") continue;

    const sections = node.parent;
    const envProperty = sections.parent;
    if (
      isObjectLiteralExpression(sections) &&
      ((isPropertyAssignment(envProperty) &&
        propertyName(envProperty.name) === "env" &&
        envProperty.initializer === sections) ||
        (isCallExpression(envProperty) &&
          isIdentifier(envProperty.expression) &&
          envProperty.expression.text === "hubEnv" &&
          envProperty.arguments[0] === sections))
    ) {
      return name;
    }
  }
}

function directEnvDeclarations(source: string) {
  const sourceFile = createSourceFile(
    "documented-env.ts",
    source,
    ScriptTarget.Latest,
    true,
    ScriptKind.TS,
  );
  const calls: CallExpression[] = [];

  function visit(node: Node) {
    if (isCallExpression(node) && isIdentifier(node.expression) && node.expression.text === "env") {
      calls.push(node);
    }
    forEachChild(node, visit);
  }

  visit(sourceFile);
  return calls;
}

function optionsHaveMode(call: CallExpression) {
  const options = call.arguments.at(-1);
  return (
    options !== undefined &&
    isObjectLiteralExpression(options) &&
    options.properties.some(
      (property) => isPropertyAssignment(property) && propertyName(property.name) === "mode",
    )
  );
}

async function canonicalDeclarations() {
  const declarations: { call: CallExpression; section: string | undefined }[] = [];
  for (const page of canonicalPages) {
    const markdown = frameworkView(await readFile(resolve(docsRoot, page), "utf8"), "Vite");
    for (const source of typescriptExamples(markdown)) {
      declarations.push(
        ...directEnvDeclarations(source).map((call) => ({ call, section: declarationSection(call) })),
      );
    }
  }
  const demoViteConfig = envLandingDemo.config?.vite;
  if (demoViteConfig) {
    declarations.push(
      ...directEnvDeclarations(demoViteConfig).map((call) => ({ call, section: declarationSection(call) })),
    );
  }
  return declarations;
}

describe("canonical Env documentation", () => {
  it("lets the section set the mode of every documented declaration", async () => {
    const declarations = await canonicalDeclarations();

    expect(
      declarations.filter(({ section }) => section === "public" || section === "define"),
    ).toHaveLength(6);
    expect(declarations.filter(({ call }) => optionsHaveMode(call))).toEqual([]);
  });

  it("finds the section of direct declarations and a mode option in them", () => {
    const source = `
      hubEnv({
        public: {
          plain: env(),
          moded: env({ mode: "build" }),
        },
        define: { target: env({ default: "preview" }) },
        server: { token: env({ mode: "runtime" }) },
      })
    `;
    const declarations = directEnvDeclarations(source);

    expect(declarations.map(declarationSection)).toEqual(["public", "public", "define", "server"]);
    expect(declarations.map(optionsHaveMode)).toEqual([false, true, false, true]);
  });
});
