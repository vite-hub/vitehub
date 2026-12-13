import { onBeforeUnmount, onMounted, ref } from "vue"

const gap = 8

export function usePillClearance(toolbar: HTMLElement | undefined) {
  const style = ref<Record<string, string>>()
  const root = toolbar?.getRootNode()
  const segment = root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : toolbar
  const pill = segment?.parentElement
  if (!pill) return style
  let frame = 0
  const read = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const rect = pill.getBoundingClientRect()
      const edge = pill.getAttribute("edge")
      if (!pill.hidden && edge === "top") style.value = { "--vh-comment-island-top": `${Math.round(rect.bottom) + gap}px` }
      else if (!pill.hidden && (!edge || edge === "bottom")) style.value = { "--vh-comment-composer-bottom": `${Math.round(innerHeight - rect.top) + gap}px` }
      else style.value = undefined
    })
  }
  const attributes = new MutationObserver(read)
  const size = typeof ResizeObserver === "function" ? new ResizeObserver(read) : undefined
  onMounted(() => {
    attributes.observe(pill, { attributeFilter: ["edge", "collapsed", "hidden", "style"] })
    size?.observe(pill)
    pill.addEventListener("transitionend", read)
    addEventListener("resize", read, { passive: true })
    read()
  })
  onBeforeUnmount(() => {
    attributes.disconnect()
    size?.disconnect()
    pill.removeEventListener("transitionend", read)
    removeEventListener("resize", read)
    cancelAnimationFrame(frame)
  })
  return style
}
