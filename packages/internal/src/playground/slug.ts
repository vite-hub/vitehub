/**
 * The id of a workspace page in file names, snapshot names, manifests, and zip names: `/learn/first-kv` is
 * `learn-first-kv`. It has no `--`, so the ids of a page's examples, `<page id>--<example id>`, never start with the id
 * of another page.
 */
export function workspacePageSlug(pagePath: string): string {
  return pagePath.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "index"
}
