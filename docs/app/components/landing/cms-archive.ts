import { readZipFiles } from "@vite-hub/internal/playground";
import { downloadZip } from "@vite-hub/ui/playground";
import { parseDocument } from "yaml";
import starter from "../../../../templates/nuxt/cms/server/seed.json";

interface PublishedPage {
  path: keyof typeof starter;
  title: string;
  text: string;
  cover: { src: string; alt: string };
}

export async function downloadSite(pages: PublishedPage[]) {
  const response = await fetch("/examples/cms.zip");
  if (!response.ok) throw new Error("Could not load the CMS starter.");
  const archive = await readZipFiles(new Uint8Array(await response.arrayBuffer()));
  const files = Object.fromEntries(Object.entries(archive).map(([name, bytes]) => [name.replace(/^cms\//, ""), bytes]));
  const seed: Record<string, string> = { ...starter };

  for (const { path, title, text, cover } of pages) {
    const fields = parseDocument(seed[path]!.split(/^---$/m)[1]!);
    fields.set("title", title);
    fields.set("cover", cover.src);
    fields.set("alt", cover.alt);
    seed[path] = `---\n${fields.toString({ lineWidth: 0 })}---\n${text.trim()}\n`;
  }

  downloadZip({ ...files, "server/seed.json": `${JSON.stringify(seed, null, 2)}\n` }, "cms");
}
