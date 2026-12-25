// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"

import { createCommentText } from "../src/anchor.ts"
import { createLegacyCommentText } from "./support/legacy-text.ts"

const current = createCommentText()
const legacy = createLegacyCommentText()

function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const pieces = ["the", "k", "𝑘", "stock", " ", "  ", " ", "\n", "New", "York", "x2", "ﬁne", "fine", "１２", "12", "ab", "a", "b", ""]

function build(next: () => number): Element[] {
  const pick = <Value>(values: readonly Value[]): Value => values[Math.floor(next() * values.length)]!
  const text = () => Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(pieces)).join("")
  const roots: Element[] = []
  function fill(parent: Element, depth: number): void {
    for (let i = 0, count = 1 + Math.floor(next() * 4); i < count; i++) {
      if (depth > 0 && next() < 0.45) {
        const child = document.createElement(pick(["p", "span", "div", "math", "mi", "style", "annotation", "mphantom"]))
        parent.append(child)
        roots.push(child)
        fill(child, depth - 1)
      } else {
        parent.append(document.createTextNode(next() < 0.1 ? "" : text()))
      }
    }
  }
  document.body.replaceChildren()
  fill(document.body, 4)
  return [document.body, ...roots]
}

function describeMatch(match: ReturnType<typeof legacy.locate>) {
  if (!match) return undefined
  const { range, score, ambiguous } = match
  return { start: [range.startContainer, range.startOffset], end: [range.endContainer, range.endOffset], score, ambiguous }
}

function quotes(next: () => number, roots: Element[]) {
  const full = document.body.textContent
  const from = (value: string, length: number, at: number) => value.slice(at, at + length)
  return Array.from({ length: 12 }, () => {
    const at = Math.floor(next() * full.length)
    const exact = from(full, 1 + Math.floor(next() * 8), at)
    const wrong = next() < 0.15
    return {
      root: next() < 0.1 ? null : roots[Math.floor(next() * roots.length)]!,
      anchor: {
        exact: wrong ? `${exact}?` : exact,
        prefix: from(full, Math.floor(next() * 6), Math.max(0, at - 6)),
        suffix: next() < 0.5 ? from(full, Math.floor(next() * 6), at + exact.length) : "",
      },
    }
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe("text locator", () => {
  it("finds the same ranges as the search that read the page for every quote", () => {
    let compared = 0
    let found = 0
    for (let seed = 1; seed <= 150; seed++) {
      const next = random(seed)
      const roots = build(next)
      const locate = current.locator()
      for (const { root, anchor } of quotes(next, roots)) {
        for (const options of [
          {},
          { rendered: true },
          { skip: "style, annotation, mphantom" },
          { rendered: true, skip: "style, annotation, mphantom", fallback: document.body },
          { fallback: roots[roots.length >> 1] },
        ]) {
          const before = describeMatch(legacy.locate(root, anchor, options))
          expect(describeMatch(locate(root, anchor, options)), `seed ${seed}`).toEqual(before)
          expect(describeMatch(current.locate(root, anchor, options)), `seed ${seed}`).toEqual(before)
          compared++
          if (before) found++
        }
      }
    }
    expect(compared).toBe(150 * 12 * 5)
    expect(found).toBeGreaterThan(compared / 4)
  })

  it("reads the text of the page once for every quote of a pass", () => {
    const sentences = Array.from({ length: 400 }, (_, index) => `<p>Sentence number ${index} says something about 𝑘 and stock.</p><style>.x{}</style>`)
    document.body.innerHTML = `<main>${sentences.join("")}</main>`
    const quote = (index: number) => ({ exact: `number ${index} says`, prefix: "Sentence ", suffix: " something" })
    const options = { rendered: true, skip: "style", fallback: document.body }
    const matches = vi.spyOn(Element.prototype, "matches")
    const normalize = vi.spyOn(String.prototype, "normalize")
    const count = () => ({ matches: matches.mock.calls.length, normalize: normalize.mock.calls.length })

    const locate = current.locator()
    const ranges = Array.from({ length: 400 }, (_, index) => locate(document.body, quote(index), options)?.range.toString())
    const pass = count()
    expect(ranges.every((range, index) => range === `number ${index} says`)).toBe(true)
    expect(pass.matches).toBeLessThanOrEqual(document.body.querySelectorAll("*").length)

    matches.mockClear()
    normalize.mockClear()
    for (let index = 0; index < 5; index++) legacy.locate(document.body, quote(index), options)
    expect(count().normalize).toBeGreaterThan(pass.normalize)
    expect(count().matches).toBeGreaterThan(pass.matches)
  })

  it("does not see changes of the page after its pass, so a new pass reads the page again", () => {
    document.body.innerHTML = "<p>alpha beta</p>"
    const quote = { exact: "beta", prefix: "alpha ", suffix: "" }
    const locate = current.locator()
    expect(locate(document.body, quote)?.range.toString()).toBe("beta")
    document.body.innerHTML = "<p>gamma</p>"
    expect(current.locator()(document.body, quote)).toBeUndefined()
  })
})
