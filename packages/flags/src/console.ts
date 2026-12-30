import type { ViteHubConsoleOperationSection } from "@vite-hub/internal/console"

/** Console section for the flags of `server/flags.ts`. It lists the result of `flags.list`. */
export const flagsConsoleSection: ViteHubConsoleOperationSection = {
  description: "See each flag of the app and the rule that the Database stores for it.",
  icon: "i-vitehub-flags",
  id: "flags",
  label: "Flags",
  view: {
    actions: [
      { confirm: "Clear the rule of {name}? The users' own choices and the default in code apply again.", input: { flag: "name" }, label: "Clear rule", operation: "flags.clear", when: { hasRule: ["true"] } },
    ],
    columns: [
      { key: "name", label: "Flag" },
      { key: "default", label: "Default" },
      { key: "rule", label: "Rule" },
      { key: "description", label: "Description", format: "excerpt" },
      { key: "updatedAt", label: "Changed", format: "datetime" },
    ],
    kind: "operation-view",
    notice: "Change a flag with no deploy: `vitehub flags set <flag> <value>` for everyone (a kill switch), with `--users`, `--roles`, or `--percent` for some users. `vitehub flags clear <flag>` removes the rule.",
    operation: "flags.list",
  },
}
