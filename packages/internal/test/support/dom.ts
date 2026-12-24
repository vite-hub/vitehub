import { vi } from "vitest"

export function stubElementSize(
  element: HTMLElement,
  width: number | (() => number),
  height: number | (() => number),
) {
  const widthSpy = vi.spyOn(element, "offsetWidth", "get")
  const heightSpy = vi.spyOn(element, "offsetHeight", "get")
  if (typeof width === "function") widthSpy.mockImplementation(width)
  else widthSpy.mockReturnValue(width)
  if (typeof height === "function") heightSpy.mockImplementation(height)
  else heightSpy.mockReturnValue(height)
}

export function stubViewportSize(width: number, height: number) {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(width)
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(height)
}

export function dragPointer(
  target: HTMLElement,
  from: [number, number],
  moves: readonly [number, number][],
  options: { bubbles?: boolean, pointerId?: number } = {},
) {
  const { bubbles = false, pointerId = 1 } = options
  target.setPointerCapture = () => {}
  target.dispatchEvent(new PointerEvent("pointerdown", { bubbles, button: 0, clientX: from[0], clientY: from[1], pointerId }))
  for (const [clientX, clientY] of moves) {
    target.dispatchEvent(new PointerEvent("pointermove", { bubbles, clientX, clientY, pointerId }))
  }
  target.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId }))
}

export function openModalDialog(parent: ParentNode = document.body): HTMLDialogElement {
  const dialog = document.createElement("dialog")
  parent.append(dialog)
  const matches = dialog.matches.bind(dialog)
  dialog.matches = selector => selector === ":modal" ? dialog.open : matches(selector)
  dialog.showModal()
  return dialog
}

export function blockTrustedHtml() {
  return vi.spyOn(ShadowRoot.prototype, "innerHTML", "set").mockImplementation(() => {
    throw new TypeError("This document requires 'TrustedHTML' assignment.")
  })
}
