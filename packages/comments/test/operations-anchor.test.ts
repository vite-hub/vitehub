// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest"

import { createAnchor, resolveAnchor } from "../src/operations-core/client.ts"

afterEach(() => {
  document.body.innerHTML = ""
})

it("makes a page anchor", () => {
  expect(createAnchor("page")).toEqual({ kind: "page" })
  expect(resolveAnchor({ kind: "page" })).toMatchObject({ detached: false, kind: "page" })
})

it("rejects a direct range outside its configured root", () => {
  document.body.innerHTML = '<main><p id="inside">Inside text</p></main><p id="outside">Outside text</p>'
  const root = document.querySelector("main")!
  const range = document.createRange()
  range.selectNodeContents(document.querySelector("#outside")!)
  expect(() => createAnchor(range, { root })).toThrow()
})

it("accepts a Selection", () => {
  document.body.innerHTML = `<p id="copy">Pick this</p>`
  const copy = document.getElementById("copy")!
  const range = document.createRange()
  range.setStart(copy.firstChild!, 5)
  range.setEnd(copy.firstChild!, 9)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)

  expect(createAnchor(selection)).toMatchObject({ kind: "text", exact: "this", prefix: "Pick " })
})

it("detaches when the text changed", () => {
  document.body.innerHTML = `<p id="copy">Old words</p>`
  const copy = document.getElementById("copy")!
  const range = document.createRange()
  range.setStart(copy.firstChild!, 0)
  range.setEnd(copy.firstChild!, 3)
  const anchor = createAnchor(range)

  copy.textContent = "New words"
  expect(resolveAnchor(anchor)).toEqual({ detached: true })
})
