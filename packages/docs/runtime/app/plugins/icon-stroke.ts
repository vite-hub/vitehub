import { docsIconStroke } from "#docs/navigation"
import { defineNuxtPlugin, useAppConfig, useDocsConfig } from "#imports"

export default defineNuxtPlugin(() => {
  const icon = useAppConfig().icon
  const { stroke } = useDocsConfig().icons
  if (!icon || icon.customize || stroke === false) return
  icon.customize = (content: string) => docsIconStroke(content, stroke)
})
