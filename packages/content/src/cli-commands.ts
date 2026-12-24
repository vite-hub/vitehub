type ContentCliOption =
  | "at" | "collection" | "cursor" | "dir" | "dry-run" | "file" | "id" | "if-base-digest" | "if-digest" | "ignore" | "limit" | "locale" | "max-age" | "media"
  | "message" | "older-than" | "override-lease" | "page-url" | "post" | "pr" | "publish" | "ref" | "revision" | "schema" | "search" | "sha" | "site"
  | "status" | "title-template" | "xml" | "yes"

type ContentCliCommandName =
  | "collections" | "list" | "get" | "status" | "diff" | "share" | "revisions" | "edit" | "delete" | "rename" | "restore"
  | "revert" | "rebase" | "publish" | "schedule" | "scheduled" | "unschedule" | "sitemap" | "schema" | "previews" | "head" | "advance" | "pin" | "unpin"
  | "check" | "infer" | "import" | "export" | "load" | "trash" | "purge" | "tenants"

export interface ContentCliCommand {
  description: string
  name: ContentCliCommandName
  options: readonly ContentCliOption[]
  positionals: readonly string[]
}

export const contentCommands: readonly ContentCliCommand[] = [
  { description: "List collections and singletons with their fields and document counts.", name: "collections", options: [], positionals: [] },
  { description: "Show a collection's fields, paths, format, URL pattern, and Comark components with their props. --json also prints the JSON Schema.", name: "schema", options: [], positionals: ["collection"] },
  { description: "List the tenants that have content, and that you may read the drafts of. Pass one to the other commands with --tenant.", name: "tenants", options: [], positionals: [] },
  { description: "List the documents of a collection with their state, title, and field issues. Reads the draft unless --ref published.", name: "list", options: ["ref", "search", "limit", "cursor"], positionals: ["collection"] },
  { description: "Print the stored file of one document, frontmatter included, and its field issues. Omit the id for a singleton.", name: "get", options: ["ref"], positionals: ["collection", "id?"] },
  { description: "Show whether each document is draft, published, changed, or deleted, with field issues and schedules.", name: "status", options: [], positionals: ["collection?", "id?"] },
  { description: "Print a unified diff of one document from published to draft, frontmatter included. Omit the id for a singleton.", name: "diff", options: [], positionals: ["collection", "id?"] },
  { description: "Print a token-free link to the draft of one document. It opens the draft on the page of the document for a person who is signed in to the Console. The person who opens it must have draft read access. Omit the id for a singleton.", name: "share", options: [], positionals: ["collection", "id?"] },
  { description: "List the revisions that saved, removed, restored, or published one document, newest first.", name: "revisions", options: ["ref", "limit", "cursor"], positionals: ["collection", "id?"] },
  { description: "Edit the draft of one document in $EDITOR, or save it from --file. Fails while someone else holds the edit lease, unless --override-lease.", name: "edit", options: ["file", "if-base-digest", "if-digest", "message", "override-lease"], positionals: ["collection", "id?"] },
  { description: "Delete one document from the draft. The next publish deletes it from the site. Asks for confirmation unless --yes. Fails while someone else holds the edit lease, unless --override-lease.", name: "delete", options: ["message", "override-lease", "yes"], positionals: ["collection", "id?"] },
  { description: "Move one document and its translations to a new id on the draft, pinned to the draft you read. The site keeps the old URL until the next publish. Fails when the new id exists or a schedule for the old id is pending.", name: "rename", options: ["message", "override-lease"], positionals: ["collection", "id", "to"] },
  { description: "List the documents deleted from the draft and not restored, sorted by path. A published document stays on the site until its deletion is published.", name: "trash", options: [], positionals: ["collection?"] },
  { description: "Drop the trash record of one document, or with --older-than of every document deleted longer ago than that, such as 30d. The revisions keep the text. Needs the permission to publish.", name: "purge", options: ["older-than"], positionals: ["collection?", "id?"] },
  { description: "Save the version of one document from an earlier revision as its draft, or without --revision the last version of a deleted document in the trash. Publishes nothing. Fails while someone else holds the edit lease, unless --override-lease.", name: "restore", options: ["locale", "revision", "message", "override-lease"], positionals: ["collection", "id?"] },
  { description: "Inside a tenant, drop the tenant's override or hide of a base document from the draft, so the draft shows the base document. Fails when the base has no such document.", name: "revert", options: ["message", "override-lease"], positionals: ["collection", "id"] },
  { description: "Inside a tenant, merge the base changes since the override started into it, and save the result to the draft. Lists the fields that both changed and saves nothing when they clash. Exits 1 then.", name: "rebase", options: ["message", "override-lease"], positionals: ["collection", "id"] },
  { description: "Publish the listed draft documents in one revision, pinned to the digests shown. Asks for confirmation unless --yes. A draft saved after the list fails the publish.", name: "publish", options: ["collection", "id", "message", "dry-run", "yes"], positionals: [] },
  { description: "Publish the listed source-locale drafts at a later time, pinned to the digests shown. A Schedule Definition that calls content.publishDue() runs it.", name: "schedule", options: ["at", "collection", "id", "message", "dry-run", "yes"], positionals: [] },
  { description: "List pending, overdue, and failed schedules, earliest first.", name: "scheduled", options: ["status"], positionals: ["collection?", "id?"] },
  { description: "Cancel a pending schedule, or dismiss a failed one.", name: "unschedule", options: [], positionals: ["schedule"] },
  { description: "Print the sitemap URLs of published documents of collections, and documents of Sources, with a url.", name: "sitemap", options: ["site", "xml"], positionals: [] },
  { description: "Print the Markdown comment with the /pr/<number> preview link of each page that a pull request adds or changes, signed when the pull request is private. --post creates or updates that one comment on GitHub with VITEHUB_GITHUB_TOKEN.", name: "previews", options: ["pr", "post", "site", "max-age"], positionals: ["action"] },
  { description: "Show the commit that each github() Source serves, the rejected commit, the last webhook delivery, and what holds the head back.", name: "head", options: [], positionals: ["source?"] },
  { description: "Move the head of a github() Source to the latest commit of its branch when every document parses and `content check` finds no error. Exits 1 when the head is held back.", name: "advance", options: [], positionals: ["source?"] },
  { description: "Serve one full commit SHA of a github() Source until unpin, for example to roll back. The commit must parse and pass the check.", name: "pin", options: [], positionals: ["sha", "source?"] },
  { description: "Remove the pin of a github() Source and move its head to the latest valid commit of its branch.", name: "unpin", options: [], positionals: ["source?"] },
  { description: "Check documents for frontmatter that does not match the schema, links to missing pages or headings, and title and description rules. Without a Source name it also checks each document of each collection on --ref (default published) against its fields, and warns about references with no target. With --dir it checks a folder without a running app. Exits 1 on errors.", name: "check", options: ["ref", "sha", "dir", "page-url", "schema", "site", "ignore", "title-template"], positionals: ["source?"] },
  { description: "Read the frontmatter of existing files and print the documents() call that describes them, with each field's type and whether it is optional. --json also lists the files that disagree on a type. It writes no file and needs no running app.", name: "infer", options: [], positionals: ["pattern"] },
  { description: "Save each Markdown, JSON, or YAML file of a folder as a draft of a collection. The id is the file path below the folder, without the extension. A file with field issues is still saved. A file that the draft already holds is skipped. Exits 1 when a write fails.", name: "import", options: ["dry-run", "publish", "message", "override-lease"], positionals: ["collection", "dir"] },
  { description: "Export one published revision and its referenced Blob files to a new archive.", name: "export", options: ["media"], positionals: ["file"] },
  { description: "Check an archive against this app. Pass --yes to copy missing files and publish missing documents.", name: "load", options: ["media", "yes"], positionals: ["file"] },
]

export const optionUsage: Record<ContentCliOption, string> = {
  "at": "--at <time>",
  "collection": "[--collection <name>]",
  "cursor": "[--cursor <cursor>]",
  "dir": "[--dir <folder>]",
  "dry-run": "[--dry-run]",
  "file": "[--file <path>|-]",
  "id": "[--id <id>...]",
  "if-base-digest": "[--if-base-digest <digest>]",
  "if-digest": "[--if-digest <digest>]",
  "media": "[--media <store:path>...]",
  "ignore": "[--ignore <path>...]",
  "limit": "[--limit <n>]",
  "locale": "[--locale <locale>]",
  "max-age": "[--max-age <seconds>]",
  "message": "[--message <text>]",
  "older-than": "--older-than <duration>",
  "override-lease": "[--override-lease]",
  "page-url": "[--page-url <pattern>]",
  "post": "[--post]",
  "pr": "--pr <number>",
  "publish": "[--publish]",
  "ref": "[--ref draft|published]",
  "revision": "[--revision <id>]",
  "schema": "[--schema <file>]",
  "search": "[--search <text>]",
  "sha": "[--sha <sha>]",
  "site": "[--site <url>]",
  "status": "[--status pending|overdue|failed]",
  "title-template": "[--title-template <pattern>]",
  "xml": "[--xml]",
  "yes": "[--yes]",
}

export const optionHelp: Record<ContentCliOption, string> = {
  "at": "  --at <time>          When to publish: an ISO timestamp with a time zone, such as 2026-10-20T09:00:00+02:00.",
  "collection": "  --collection <name>  Select one collection. Omit it to select every collection.",
  "cursor": "  --cursor <cursor>    Continue after this cursor. The command prints the next cursor.",
  "dir": "  --dir <folder>       Check this folder of the working tree as one Source, without a running app. For CI.",
  "dry-run": "  --dry-run            List the changes, with each draft digest and field issue count, and change nothing.",
  "file": "  --file <path>        Save this file as the draft instead of opening an editor. `-` reads standard input.",
  "id": "  --id <id>            Select only this document of --collection. Repeatable.",
  "if-base-digest": "  --if-base-digest <digest> In a tenant, settle a rebase conflict: record this base digest, as `rebase` prints it, for the saved override.",
  "if-digest": "  --if-digest <digest> Save only if the draft still has this digest, as `get --json` prints it.",
  "media": "  --media <store:path> Allow a referenced Blob file or folder (trailing /), such as default:covers/. Repeatable.",
  "ignore": "  --ignore <path>      With --dir: a link target that another route serves, such as /docs/*/diagnostics/**. Repeatable.",
  "limit": "  --limit <n>          Show at most n entries. Defaults to 20 for revisions and 50 for list. Maximum 100.",
  "locale": "  --locale <locale>   Restore this translation from the trash.",
  "max-age": "  --max-age <seconds>  How long signed links work: 3600 (one hour) by default, 86400 at most.",
  "message": "  --message <text>     Revision message.",
  "older-than": "  --older-than <time>  Purge every record deleted longer ago than this, such as 30d.",
  "override-lease": "  --override-lease     Write even while another session holds the edit lease of the document.",
  "page-url": "  --page-url <pattern> With --dir: the page URL of each document, such as /blog/:id. Defaults to the document path.",
  "post": "  --post               Create or update the comment on GitHub with VITEHUB_GITHUB_TOKEN instead of printing it.",
  "pr": "  --pr <number>        The pull request of the github() Source that previews read.",
  "publish": "  --publish            Publish the imported drafts in one revision after the import.",
  "ref": "  --ref <ref>          `draft` or `published`. Defaults to `draft`, and to `published` for check. For revisions, `draft` lists saves and `published` publishes.",
  "revision": "  --revision <id>      The revision to restore from, as `vitehub content revisions` lists it. Without it, restore from the trash.",
  "schema": "  --schema <file>      With --dir: a JSON Schema file that the frontmatter must match.",
  "search": "  --search <text>      Only documents whose search fields contain the text.",
  "sha": "  --sha <sha>          Check this full commit SHA of a github() Source, or of the collections on the GitHub store when the app has no github() Source.",
  "site": "  --site <url>         Public origin of the URLs. Defaults to defineContent({ seo: { site } }).",
  "status": "  --status <status>    Only pending, overdue, or failed schedules.",
  "title-template": "  --title-template <p> With --dir: the <title> pattern of the site, such as \"%s · ViteHub\", for the title length rule.",
  "xml": "  --xml                Print the sitemap XML that /sitemap.xml serves.",
  "yes": "  --yes, -y            Do it without asking for confirmation.",
}

export const booleanOptions = Object.entries({ "dry-run": "dryRun", "override-lease": "overrideLease", "post": "post", "publish": "publish", "xml": "xml", "yes": "yes" } as const)
export const valueOptions = ["at", "collection", "cursor", "dir", "file", "id", "if-base-digest", "if-digest", "ignore", "limit", "locale", "max-age", "media", "message", "older-than", "page-url", "pr", "ref", "revision", "schema", "search", "sha", "site", "status", "title-template"] as const
