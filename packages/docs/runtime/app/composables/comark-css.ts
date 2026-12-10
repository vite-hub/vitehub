import file, { base as baseAsset, extra as extraAsset, names } from "#docs/comark-css"
import { useHead, useRuntimeConfig } from "#imports"
import { toValue, type MaybeRefOrGetter } from "vue"

import { comarkCssLinks, comarkCssTiers } from "../utils/comark-css"

import type { Node as ComarkNode } from "comark"

const manifest = { file, names, base: baseAsset, extra: extraAsset }

export function useDocsComarkCss(
  nodes: MaybeRefOrGetter<readonly ComarkNode[]>,
  overrides: MaybeRefOrGetter<Readonly<Record<string, unknown>>>,
  comarkBlocks: Readonly<Record<string, unknown>>,
) {
  const { baseURL, cdnURL } = useRuntimeConfig().app
  const baseUrl = cdnURL || baseURL
  useHead(() => ({
    link: comarkCssLinks(baseUrl, manifest, comarkCssTiers(toValue(nodes), toValue(overrides), comarkBlocks)),
  }))
}
