// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"

import { createCommentText } from "../src/anchor.ts"

const current = createCommentText()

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

function describeMatch(match: ReturnType<typeof current.locate>) {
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
  it("finds the same ranges for a shared locator as for a fresh search of every quote", () => {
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
          const alone = describeMatch(current.locate(root, anchor, options))
          expect(describeMatch(locate(root, anchor, options)), `seed ${seed}`).toEqual(alone)
          compared++
          if (alone) found++
        }
      }
    }
    expect(compared).toBe(150 * 12 * 5)
    expect(found).toBeGreaterThan(compared / 4)
  })

  describe("fixed quotes", () => {
    function resolve(html: string, anchor: { exact: string, prefix?: string, suffix?: string }, options: Parameters<typeof current.locate>[2] = {}) {
      document.body.innerHTML = html
      const quote = { prefix: "", suffix: "", ...anchor }
      const match = current.locator()(document.body, quote, options)
      expect(describeMatch(current.locate(document.body, quote, options))).toEqual(describeMatch(match))
      return match
    }

    it("matches a ligature and full-width digits only in rendered text", () => {
      expect(resolve("<p>a ﬁne day</p>", { exact: "fine day" })).toBeUndefined()
      expect(resolve("<p>a ﬁne day</p>", { exact: "fine day" }, { rendered: true })?.range.toString()).toBe("ﬁne day")
      expect(resolve("<p>total １２ items</p>", { exact: "12 items" }, { rendered: true })?.range.toString()).toBe("１２ items")
    })

    it("keeps 𝑘 in math apart from a plain k in prose", () => {
      const html = "<p>stock k</p><math><mi>𝑘</mi></math>"
      const match = resolve(html, { exact: "𝑘" }, { rendered: true })
      expect(match?.range.startContainer.parentElement?.tagName.toLowerCase()).toBe("mi")
      expect(resolve("<p>stock k</p>", { exact: "𝑘" }, { rendered: true })).toBeUndefined()
    })

    it("matches a quote across nodes", () => {
      const match = resolve("<p>Hello <b>big</b> world</p>", { exact: "big world" })
      expect(match?.range.toString()).toBe("big world")
      expect(match?.range.startContainer.parentElement?.tagName.toLowerCase()).toBe("b")
    })

    it("steps over empty text nodes", () => {
      document.body.replaceChildren(...["ab", "", "", "cd"].map(text => document.createTextNode(text)))
      const match = current.locator()(document.body, { exact: "bc", prefix: "", suffix: "" })
      expect(match?.range.toString()).toBe("bc")
      expect([match?.range.startContainer.nodeValue, match?.range.startOffset]).toEqual(["ab", 1])
      expect([match?.range.endContainer.nodeValue, match?.range.endOffset]).toEqual(["cd", 1])
    })

    it.each([false, true])("requires the only saved side to identify a local quote (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Available tomorrow.</p>"
      const paragraph = document.body.firstElementChild
      const options = { rendered, fallback: document.body }
      const anchor = { exact: "Available", prefix: "", suffix: " in Madrid." }
      expect(current.locate(paragraph, anchor, options)).toBeUndefined()
      expect(current.locate(paragraph, { ...anchor, suffix: " to" }, options)?.range.toString()).toBe(anchor.exact)
    })

    it("keeps the only local literal when rendered matches share a short prefix fragment", () => {
      document.body.innerHTML = "<p>First: New York.</p><p>Last: New  York.</p>"
      const anchor = { exact: "New York", prefix: "Next: ", suffix: "" }
      const options = { rendered: true, fallback: document.body }
      expect(current.locate(document.body.firstElementChild, anchor, options)?.range.toString()).toBe(anchor.exact)
      expect(current.locate(document.body.lastElementChild, anchor, options)).toBeUndefined()
    })

    it("does not break a rendered tie with no shared context", () => {
      document.body.innerHTML = "<p>Visit New York</p><p>Explore New  York</p>"
      const anchor = { exact: "New York", prefix: "Next: ", suffix: "" }
      expect(current.locate(document.body.firstElementChild, anchor, { rendered: true, fallback: document.body })).toBeUndefined()
    })

    it.each([false, true])("prefers an intact one-sided passage over a duplicate run (rendered %s)", (rendered) => {
      for (const [prefix, suffix] of [["", " easy."], ["This is ", ""]] as const) {
        const anchor = { exact: "very", prefix, suffix }
        const match = resolve(`<p>${prefix}very very${suffix}</p><p>${prefix}very${suffix}</p>`, anchor, { rendered })
        expect(match?.ambiguous).toBe(false)
        expect(match?.range.startContainer.parentElement).toBe(document.body.lastElementChild)
      }
    })

    it.each([false, true])("detaches when a weak moved match outranks the local occurrence (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Available tomorrow.</p><p>Available in Paris.</p>"
      const anchor = { exact: "Available", prefix: "", suffix: " in Madrid." }
      expect(current.locate(document.body.firstElementChild, anchor, { rendered, fallback: document.body })).toBeUndefined()
    })

    it.each([false, true])("detaches weak one-sided ties even at the saved position (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Available now.</p><p>Available tomorrow.</p>"
      const anchor = { exact: "Available", prefix: "", suffix: " in Madrid." }
      expect(current.locate(document.body.firstElementChild, anchor, { rendered, fallback: document.body })).toBeUndefined()
    })

    it.each([false, true])("prefers an intact passage over a duplicated word (rendered %s)", (rendered) => {
      const anchor = { exact: "very", prefix: "This is ", suffix: " easy." }
      const match = resolve("<p>This is very very easy.</p><p>This is very easy.</p>", anchor, { rendered })
      expect(match?.ambiguous).toBe(false)
      expect(match?.range.startContainer).toBe(document.querySelectorAll("p")[1]!.firstChild)
    })

    it("detaches when two moved occurrences tie above the local score on punctuation", () => {
      document.body.innerHTML = "<p>Available tomorrow.</p><p>Available: Paris.</p><p>Available: Bilbao.</p>"
      const anchor = { exact: "Available", prefix: "", suffix: ": Madrid." }
      expect(current.locate(document.body.firstElementChild, anchor, { rendered: true, fallback: document.body })).toBeUndefined()
    })

    it.each([false, true])("limits duplicate runs to one paragraph (rendered %s)", (rendered) => {
      const anchor = { exact: "very", prefix: "", suffix: " easy." }
      document.body.innerHTML = "<p>very</p><p>very easy.</p>"
      const match = current.locate(document.body.lastElementChild, anchor, { rendered, fallback: document.body })
      expect(match?.ambiguous).toBe(false)
      expect(match?.range.startContainer.parentElement).toBe(document.body.lastElementChild)
      expect(resolve("<p><em>very</em> <strong>very</strong> easy.</p>", anchor, { rendered })?.ambiguous).toBe(true)
    })

    it.each([false, true])("ignores word fragments in duplicate runs (rendered %s)", (rendered) => {
      const match = resolve("Put the button on the table.", { exact: "on", prefix: "", suffix: " the table." }, { rendered })
      expect(match?.ambiguous).toBe(false)
      expect(match?.range.startOffset).toBe(15)
    })

    it.each([false, true])("reports duplicated words as ambiguous (rendered %s)", (rendered) => {
      for (const exact of ["very", "really"]) {
        for (const [prefix, suffix] of [["This is ", " easy."], ["This is ", "."], ["A ", " easy."], ["", " easy."], ["This is ", ""]] as const) {
          const anchor = { exact, prefix, suffix }
          expect(resolve(`${prefix}${exact} ${exact}${suffix}`, anchor, { rendered })?.ambiguous).toBe(true)
        }
      }
    })

    it("reports a quote that fits twice as ambiguous, and picks by context", () => {
      const html = "<p>go on</p><p>go off</p>"
      expect(resolve(html, { exact: "go", suffix: " o" })?.ambiguous).toBe(true)
      const second = resolve(html, { exact: "go", suffix: " off" })
      expect(second?.ambiguous).toBe(false)
      expect(second?.range.startContainer).toBe(document.querySelectorAll("p")[1]!.firstChild)
    })

    it("leaves out skipped elements and falls back to the other element", () => {
      const html = "<main><p>alpha</p><style>beta</style></main><aside>beta</aside>"
      expect(resolve(html, { exact: "beta" }, { skip: "style" })?.range.startContainer.parentElement?.tagName.toLowerCase()).toBe("aside")
      const main = document.querySelector("main")!
      const moved = current.locator()(main, { exact: "beta", prefix: "", suffix: "" }, { skip: "style", fallback: document.body })
      expect(moved?.range.startContainer.parentElement?.tagName.toLowerCase()).toBe("aside")
    })

    it("uses the full context to move a quote and leaves it detached if only another passage repeats it", () => {
      document.body.innerHTML = "<p>Other chapter: <strong>the same</strong> <em>words</em> end here.</p>"
      const first = document.querySelector("p")!
      const anchor = { exact: "the same words", prefix: "First chapter: ", suffix: " starts here." }
      const options = { rendered: true, fallback: document.body }

      expect(current.locate(first, anchor, options)).toBeUndefined()

      document.body.insertAdjacentHTML("beforeend", "<p>First chapter: <strong>the same</strong> <em>words</em> starts here.</p>")
      const moved = current.locate(first, anchor, options)
      expect(moved?.ambiguous).toBe(false)
      expect(moved?.range.startContainer.parentElement?.closest("p")).toBe(document.body.lastElementChild)
    })

    it.each([false, true])("prefers an edit with both saved sides over a local exact match (rendered %s)", (rendered) => {
      const anchor = { exact: "blue button", prefix: "Please select the ", suffix: " today. Also select the blue but" }
      const match = resolve("Please select the blue baton today. Also select the blue button tomorrow.", anchor, { rendered })
      expect(match?.ambiguous).toBe(false)
      expect(match?.range.toString()).toBe("blue baton")
    })

    it.each([false, true])("keeps adjacent insertions outside an unchanged quote (rendered %s)", (rendered) => {
      const anchor = { exact: "blue button", prefix: "Please select the ", suffix: " today." }
      for (const phrase of ["big blue button", "blue button now", "a blue button!"]) {
        const text = `Please select the ${phrase} today.`
        expect(resolve(text, anchor, { rendered })?.range.toString()).toBe(anchor.exact)
        document.body.innerHTML = `<p>${text}</p>`
        const match = current.locate(document.body.firstElementChild, anchor, { rendered, fallback: document.body })
        expect(match?.ambiguous).toBe(false)
        expect(match?.range.toString()).toBe(anchor.exact)
      }
    })

    it.each([false, true])("rejects a tie on the only saved side even when one occurrence is local (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Available in Paris.</p><p>Available in Bilbao.</p>"
      const anchor = { exact: "Available", prefix: "", suffix: " in Madrid." }
      expect(current.locate(document.body.firstElementChild, anchor, { rendered, fallback: document.body })).toBeUndefined()
    })

    it.each([false, true])("prefers stronger one-sided context after a paragraph moves (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Available tomorrow.</p><p>Available in Malaga.</p>"
      const anchor = { exact: "Available", prefix: "", suffix: " in Madrid." }
      for (const element of [document.body.firstElementChild, null]) {
        const match = current.locate(element, anchor, { rendered, fallback: document.body })
        expect(match?.range.startContainer.parentElement).toBe(document.body.lastElementChild)
      }
    })

    it.each([false, true])("uses short context only in the original paragraph (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Introduction</p><p>A blue button!</p>"
      const anchor = { exact: "blue button", prefix: "A ", suffix: "." }
      const options = { rendered, fallback: document.body }
      expect(current.locate(document.body.lastElementChild, anchor, options)?.range.toString()).toBe(anchor.exact)
      expect(current.locate(document.body.firstElementChild, anchor, options)).toBeUndefined()
      document.body.lastElementChild!.textContent = "A blue button."
      expect(current.locate(document.body.firstElementChild, anchor, options)).toBeUndefined()
      expect(current.locate(document.body.lastElementChild, anchor, options)?.range.toString()).toBe(anchor.exact)
    })

    it.each([false, true])("ranks an intact passage above an edited one across elements (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Please select the blue button today.</p><p>Please select the blue baton today.</p>"
      const anchor = { exact: "blue button", prefix: "Please select the ", suffix: " today." }
      const intact = current.locate(document.body.firstElementChild, anchor, { rendered })
      const edited = current.locate(document.body.lastElementChild, anchor, { rendered })
      expect(intact!.score).toBeGreaterThan(edited!.score)
    })

    it.each([false, true])("keeps edited quotes with short context in their original paragraph (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>Introduction</p><p>The blue baton now</p>"
      const anchor = { exact: "blue button", prefix: "The ", suffix: " now" }
      const options = { fallback: document.body, rendered }
      expect(current.locate(document.body.firstElementChild, anchor, options)).toBeUndefined()
      expect(current.locate(document.body.lastElementChild, anchor, options)?.range.toString()).toBe("blue baton")
    })

    it.each([false, true])("keeps a unique local quote with one short side intact (rendered %s)", (rendered) => {
      document.body.innerHTML = "<p>The blue button later</p>"
      const anchor = { exact: "blue button", prefix: "The ", suffix: " now" }
      const match = current.locate(document.body.firstElementChild, anchor, { rendered, fallback: document.body })
      expect(match?.range.toString()).toBe(anchor.exact)
    })

    it.each([false, true])("keeps a duplicate tied with a separate typo ambiguous (rendered %s)", (rendered) => {
      const anchor = { exact: "really", prefix: "This is ", suffix: " easy." }
      expect(resolve("This is really really easy. This is realy easy.", anchor, { rendered })?.ambiguous).toBe(true)
    })

    it.each([false, true])("prefers an unchanged quote over a shorter edit at an internal suffix (rendered %s)", (rendered) => {
      const anchor = { exact: "red, orange, yellow, green, purple and blue", prefix: "Pick ", suffix: " and " }
      expect(resolve(`Pick ${anchor.exact} or black`, anchor, { rendered })?.range.toString()).toBe(anchor.exact)
      const match = resolve(`Pick ${anchor.exact}! and black`, anchor, { rendered })
      expect(match?.ambiguous).toBe(false)
      expect(match?.range.toString()).toBe(anchor.exact)
    })

    it("uses the same rendered edit context with or without spaces", () => {
      const anchor = { exact: "blue button", prefix: "The", suffix: "now" }
      expect(resolve("The blue baton now", anchor, { rendered: true })?.range.toString()).toBe("blue baton")
    })

    it("counts a single range once when the saved suffix repeats", () => {
      const anchor = { exact: "very bright shiny blue button", prefix: "Please select the ", suffix: " now!" }
      const match = resolve("Please select the very bright shiny blue button! now! now!", anchor, { rendered: true })
      expect(match?.range.toString()).toBe(anchor.exact)
      expect(match?.ambiguous).toBe(false)
    })

    it("recovers a small edit when both sides still identify the passage", () => {
      document.body.innerHTML = "<p>Other chapter: the same phrase ends here.</p><p>First chapter: <strong>the same</strong> <em>sentence</em> starts here.</p>"
      const first = document.querySelector("p")!
      const anchor = { exact: "the same phrase", prefix: "First chapter: ", suffix: " starts here." }
      const locate = () => current.locate(first, anchor, { rendered: true, fallback: document.body })

      expect(locate()?.range.toString()).toBe("the same sentence")

      document.body.insertAdjacentHTML("beforeend", "<p>First chapter: the same section starts here.</p>")
      expect(locate()?.ambiguous).toBe(true)

      document.body.innerHTML = "<p>First chapter: a brand new line starts here.</p>"
      expect(current.locate(null, anchor, { rendered: true, fallback: document.body })).toBeUndefined()
    })

    it.each([
      ["The second chapter: ", " starts here and goes on."],
      ["Frist chapter: ", " starts here and goes on."],
      ["First chapter: ", " begin here and goes on."],
      ["Second chapter: ", " starts here and then stops."],
    ])("keeps an exact quote with the surrounding text %s … %s", (prefix, suffix) => {
      const anchor = { exact: "the same words", prefix: "First chapter: ", suffix: " starts here and goes on." }
      for (const other of ["", "<p>Somewhere else: the same words finish there.</p>"]) {
        document.body.innerHTML = `<p>${prefix}<b>the same</b> words${suffix}</p>${other}`
        const paragraph = document.querySelector("p")!
        const match = current.locate(paragraph, anchor, { rendered: true, fallback: document.body })
        expect(match?.ambiguous).toBe(false)
        expect(match?.range.toString()).toBe(anchor.exact)
        expect(match?.range.startContainer.parentElement?.closest("p")).toBe(paragraph)
      }
    })

    it("leaves a quote detached when neither surrounding phrase identifies its block", () => {
      document.body.innerHTML = "<p>Unrelated introduction: the same words close the document.</p>"
      const paragraph = document.querySelector("p")!
      const anchor = { exact: "the same words", prefix: "First chapter: ", suffix: " starts here and goes on." }

      expect(current.locate(paragraph, anchor, { rendered: true, fallback: document.body })).toBeUndefined()
    })

    it.each([
      ["Second chapter: ", " starts here and goes on."],
      ["First chapter: ", " begins here and goes on."],
    ])("finds the original paragraph after an insertion and a context edit %s … %s", (prefix, suffix) => {
      document.body.innerHTML = "<p>First chapter: <strong>the same words</strong> starts here and goes on.</p>"
      const paragraph = document.querySelector("p")!
      const selection = document.createRange()
      selection.selectNodeContents(paragraph.querySelector("strong")!)
      const quote = current.capture(paragraph, selection)

      paragraph.innerHTML = `${prefix}<strong>the same words</strong>${suffix}`
      paragraph.insertAdjacentHTML("beforebegin", "<p>Somewhere else: the same words finish there.</p>")
      const previousPosition = document.querySelector("p")!
      const match = current.locate(previousPosition, quote, { rendered: true, fallback: document.body })

      expect(match?.ambiguous).toBe(false)
      expect(match?.range.toString()).toBe(quote.exact)
      expect(match?.range.startContainer.parentElement?.closest("p")).toBe(paragraph)
    })

    it("leaves competing old contexts detached when both passages retain the same evidence", () => {
      document.body.innerHTML = "<p>Second chapter: the same words start here.</p><p>Third chapter: the same words start here.</p>"
      const paragraph = document.querySelector("p")!
      const anchor = { exact: "the same words", prefix: "First chapter: ", suffix: " start here." }

      expect(current.locate(paragraph, anchor, { rendered: true, fallback: document.body })).toBeUndefined()
    })

    it("flags indistinguishable quotes even if one sits at the original position", () => {
      document.body.innerHTML = "<p>Alpha says yes.</p><p>Alpha says yes.</p>"
      const anchor = { exact: "says", prefix: "Alpha ", suffix: " yes." }
      const first = document.querySelector("p")
      const options = { fallback: document.body }
      expect(current.locate(first, anchor, options)?.ambiguous).toBe(true)
      expect(current.locate(first, { exact: "Alpha says yes.", prefix: "", suffix: "" }, options)).toBeUndefined()
    })
  })

  it("does not normalize each occurrence of a repeated character in a long text node", () => {
    document.body.textContent = "Long text with spaces and 東京. ".repeat(500) + "ﬁnal word"
    const normalize = vi.spyOn(String.prototype, "normalize")
    const match = current.locate(document.body, { exact: "final word", prefix: "", suffix: "" }, { rendered: true })
    expect(match?.range.toString()).toBe("ﬁnal word")
    expect(normalize.mock.calls.length).toBeLessThan(100)
  })

  it("reads the text of the page once for every quote of a pass, and a search of one quote at a time reads it again", () => {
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
    for (let index = 0; index < 5; index++) current.locate(document.body, quote(index), options)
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
