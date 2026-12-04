import { docsPageIcon, docsRailIcon, docsSectionIcon } from "#docs/navigation"
import { useDocsConfig } from "./docs"

import type { DocsAppPage, DocsSection } from "@vite-hub/docs"

export function useDocsIcons() {
  const { icons } = useDocsConfig()
  return {
    page: (page: Pick<DocsAppPage, "path" | "icon">) => docsPageIcon(icons, page),
    section: (section: Pick<DocsSection<DocsAppPage>, "id" | "icon">) => docsSectionIcon(icons, section),
    rail: (section: Pick<DocsSection<DocsAppPage>, "id" | "icon">) => docsRailIcon(icons, section),
  }
}
