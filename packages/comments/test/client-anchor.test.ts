// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createBoxAnchor, createCommentTargets, createCommentText } from "../src/anchor.ts"
import { createRangeResolver } from "../src/client-anchor.ts"
import { createAnchor, resolveAnchor, resolveAnchors, type ResolvedAnchor } from "../src/client.ts"

interface Box { left: number, top: number, width: number, height: number }

const boxes = new WeakMap<Element, Box>()
function place(element: Element, box: Box): void {
  boxes.set(element, box)
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = boxes.get(this) ?? { left: 0, top: 0, width: 0, height: 0 }
    return { ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => box }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ""
})

function page(html: string): void {
  document.body.innerHTML = html
}

function resolved(position: ReturnType<typeof resolveAnchor>): ResolvedAnchor {
  if (position.detached) throw new Error("The anchor is detached.")
  return position
}

describe("createAnchor selectors", () => {
  it.each(["", "root"])("anchors the configured root element with id %s", (id) => {
    page(`<main id="${id}"><button>Buy</button></main>`)
    const root = document.querySelector("main")!
    place(root, { left: 20, top: 30, width: 200, height: 100 })
    const anchor = createAnchor(root, { root })
    expect(resolved(resolveAnchor(anchor, root))).toMatchObject({ element: root, x: 120, y: 80 })
  })

  it("prefers data-comment-id, then id, then data-testid", () => {
    page(`<div id="a" data-testid="t" data-comment-id="c"></div><div id="b" data-testid="u"></div><div data-testid="v"></div>`)
    const [first, second, third] = [...document.body.children]
    expect(createAnchor(first!)).toMatchObject({ kind: "element", selector: `[data-comment-id="c"]` })
    expect(createAnchor(second!)).toMatchObject({ selector: "#b" })
    expect(createAnchor(third!)).toMatchObject({ selector: `[data-testid="v"]` })
  })

  it("skips a stable attribute that is not unique", () => {
    page(`<ul><li id="x">One</li><li id="x">Two</li></ul>`)
    const second = document.querySelectorAll("li")[1]!
    const anchor = createAnchor(second)
    expect(anchor).toMatchObject({ selector: expect.stringContaining("nth-of-type(2)") })
    expect(document.querySelector(anchor.kind === "element" ? anchor.selector : "")).toBe(second)
  })

  it("builds a short structural path from the nearest stable ancestor", () => {
    page(`<main><div><p>A</p><p>B</p></div><section id="plans"><div><p>A</p><p>B</p></div></section></main>`)
    const second = document.querySelectorAll("p")[3]!
    expect(createAnchor(second)).toMatchObject({ selector: "#plans > div > p:nth-of-type(2)" })
  })

  it.each([":r1:", "«r2»", "_r_3_", "radix-:r4:-trigger", "headlessui-menu-button-5", "v-1", "data-v-7ba5bd90", "3f9c2e1b7a4d", "12345678", "ember123"])(
    "does not use the generated id %s",
    (id) => {
      page(`<section><div id="${id}"><p>A</p><p>B</p></div></section>`)
      const second = document.querySelectorAll("p")[1]!
      const anchor = createAnchor(second)
      expect(anchor).toMatchObject({ selector: "p:nth-of-type(2)" })
      expect(JSON.stringify(anchor)).not.toContain(id)
      expect(createAnchor(document.getElementById(id)!)).toMatchObject({ selector: "div" })
    },
  )

  it("still uses an id that a person chose", () => {
    page(`<div id="pricing-table"><p>A</p></div>`)
    expect(createAnchor(document.querySelector("p")!)).toMatchObject({ selector: "p" })
    expect(createAnchor(document.getElementById("pricing-table")!)).toMatchObject({ selector: "#pricing-table" })
  })

  it("stops the path as soon as it is unique", () => {
    page(`<main><nav><a href="/">Home</a></nav><footer><small>Hi</small></footer></main>`)
    expect(createAnchor(document.querySelector("small")!)).toMatchObject({ selector: "small" })
  })
})

it("only hit-tests the configured element root and its descendants", () => {
  page('<aside id="outside"></aside><main id="root"><button id="inside">Buy</button></main>')
  const root = document.getElementById("root")!
  const inside = document.getElementById("inside")!
  const outside = document.getElementById("outside")!
  place(root, { left: 0, top: 0, width: 200, height: 200 })
  place(inside, { left: 0, top: 0, width: 100, height: 100 })
  document.elementsFromPoint = () => [outside, inside, root, document.body]
  const anchor = createAnchor({ x: 20, y: 20 }, { root })
  expect(resolved(resolveAnchor(anchor, root)).element).toBe(inside)
  document.elementsFromPoint = () => [outside, root, document.body]
  expect(resolved(resolveAnchor(createAnchor({ x: 20, y: 20 }, { root }), root)).element).toBe(root)
  document.elementsFromPoint = () => [outside, document.body]
  expect(() => createAnchor({ x: 20, y: 20 }, { root })).toThrow()
})

it.each(["div", "img"])("crops the leading part of an area outside a %s", tag => {
  page(`<${tag} id="target"></${tag}>`)
  const target = document.getElementById("target")!
  place(target, { left: 100, top: 100, width: 200, height: 100 })
  const anchor = createAnchor(target, { area: { left: 0, top: 50, width: 200, height: 100 } })
  expect(anchor).toMatchObject({ x: 0, y: 0, width: 500, height: 500 })
})

describe("anchor round trips", () => {
  it("stores offsets in thousandths of the element box and finds the same point again", () => {
    page(`<div id="card"></div>`)
    const card = document.getElementById("card")!
    place(card, { left: 100, top: 200, width: 400, height: 100 })

    const anchor = createAnchor(card, { point: { x: 200, y: 250 } })
    expect(anchor).toEqual({ kind: "element", selector: "#card", x: 250, y: 500 })
    expect(resolved(resolveAnchor(anchor))).toMatchObject({ x: 200, y: 250, kind: "element" })
  })

  it("follows the element after a layout change", () => {
    page(`<div id="card"></div>`)
    const card = document.getElementById("card")!
    place(card, { left: 0, top: 0, width: 200, height: 200 })
    const anchor = createAnchor(card, { point: { x: 50, y: 150 } })

    place(card, { left: 40, top: 300, width: 800, height: 400 })
    expect(resolved(resolveAnchor(anchor))).toMatchObject({ x: 40 + 200, y: 300 + 300 })
  })

  it("finds an element that moved in the DOM when it has an id", () => {
    page(`<section><div id="card"></div></section><aside></aside>`)
    const card = document.getElementById("card")!
    place(card, { left: 0, top: 0, width: 100, height: 100 })
    const anchor = createAnchor(card)

    document.querySelector("aside")!.append(card)
    expect(resolved(resolveAnchor(anchor)).element).toBe(card)
  })

  it("creates an anchor from a point over an element and skips ignored elements", () => {
    page(`<div id="card"></div><div id="layer"></div>`)
    const card = document.getElementById("card")!
    const layer = document.getElementById("layer")!
    place(card, { left: 0, top: 0, width: 100, height: 100 })
    document.elementsFromPoint = () => [layer, card, document.body]

    const anchor = createAnchor({ x: 10, y: 20 }, { ignore: element => element.id === "layer" })
    expect(anchor).toEqual({ kind: "element", selector: "#card", x: 100, y: 200 })
  })

  it("reports a detached anchor when the element is gone or hidden", () => {
    page(`<div id="card"></div>`)
    const card = document.getElementById("card")!
    place(card, { left: 0, top: 0, width: 100, height: 100 })
    const anchor = createAnchor(card)

    place(card, { left: 0, top: 0, width: 0, height: 0 })
    expect(resolveAnchor(anchor)).toEqual({ detached: true })
    card.remove()
    expect(resolveAnchor(anchor)).toEqual({ detached: true })
  })

  it("returns detached for a selector that is not valid", () => {
    expect(resolveAnchor({ kind: "element", selector: "div[", x: 0, y: 0 })).toEqual({ detached: true })
  })

  it("keeps an area inside its element and resolves its size", () => {
    page(`<div id="hero"></div>`)
    const hero = document.getElementById("hero")!
    place(hero, { left: 0, top: 0, width: 1000, height: 500 })

    const anchor = createAnchor(hero, { area: { left: 100, top: 50, width: 2000, height: 100 } })
    expect(anchor).toEqual({ kind: "area", selector: "#hero", x: 100, y: 100, width: 900, height: 200 })

    place(hero, { left: 10, top: 10, width: 2000, height: 1000 })
    expect(resolved(resolveAnchor(anchor))).toMatchObject({ x: 210, y: 110, width: 1800, height: 200 })
  })

  it("makes an image anchor for a point or an area on an img", () => {
    page(`<img id="photo" alt="">`)
    const photo = document.getElementById("photo")!
    place(photo, { left: 0, top: 0, width: 200, height: 100 })

    expect(createAnchor(photo, { point: { x: 100, y: 50 } })).toEqual({ kind: "image", selector: "#photo", x: 500, y: 500 })
    expect(createAnchor(photo, { area: { left: 0, top: 0, width: 100, height: 50 } })).toEqual({
      kind: "image",
      selector: "#photo",
      x: 0,
      y: 0,
      width: 500,
      height: 500,
    })
  })

  it("makes a page anchor", () => {
    expect(createAnchor("page")).toEqual({ kind: "page" })
    expect(resolveAnchor({ kind: "page" })).toMatchObject({ detached: false, kind: "page" })
  })

  it("throws a coded error when nothing can be anchored", () => {
    document.elementsFromPoint = () => []
    expect(() => createAnchor({ x: 1, y: 1 })).toThrowError(expect.objectContaining({ code: "COMMENTS_R0001" }))
    const range = document.createRange()
    expect(() => createAnchor(range)).toThrowError(expect.objectContaining({ code: "COMMENTS_R0001" }))
  })
})

describe("text anchors", () => {
  function select(node: Node, start: number, end: number): Range {
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    return range
  }

  it("quotes a selection with its prefix and suffix and finds it again", () => {
    page(`<p id="copy">Ship it today. Ship it tomorrow. Ship it never.</p>`)
    const copy = document.getElementById("copy")!
    place(copy, { left: 10, top: 20, width: 300, height: 40 })
    const text = copy.firstChild!

    const anchor = createAnchor(select(text, 33, 40), { context: 8 })
    expect(anchor).toEqual({ kind: "text", selector: "#copy", exact: "Ship it", prefix: "morrow. ", suffix: " never." })

    const position = resolved(resolveAnchor(anchor))
    expect(position).toMatchObject({ kind: "text", element: copy, x: 318, y: 40 })
  })

  it("picks the quote whose surroundings match when the text repeats", () => {
    page(`<p id="copy">Go. Stop. Go. Stop.</p>`)
    const copy = document.getElementById("copy")!
    place(copy, { left: 0, top: 0, width: 100, height: 20 })
    vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
      const start = this.startOffset
      const box = { left: start * 10, top: 0, width: 20, height: 20 }
      return { ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => box }
    })
    vi.spyOn(Range.prototype, "getClientRects").mockImplementation(() => [] as unknown as DOMRectList)

    const anchor = createAnchor(select(copy.firstChild!, 10, 13), { context: 6 })
    expect(anchor).toMatchObject({ exact: "Go.", prefix: "Stop. ", suffix: " Stop." })
    expect(resolved(resolveAnchor(anchor))).toMatchObject({ x: 128, y: 10 })
  })

  it("quotes text across elements using the nearest common element", () => {
    page(`<p id="copy">Hello <b>big</b> world</p>`)
    const copy = document.getElementById("copy")!
    place(copy, { left: 0, top: 0, width: 100, height: 20 })
    const range = document.createRange()
    range.setStart(copy.firstChild!, 3)
    range.setEnd(copy.lastChild!, 3)

    const anchor = createAnchor(range, { context: 4 })
    expect(anchor).toMatchObject({ kind: "text", selector: "#copy", exact: "lo big wo", prefix: "Hel", suffix: "rld" })
    expect(resolveAnchor(anchor).detached).toBe(false)
  })

  it("accepts a Selection", () => {
    page(`<p id="copy">Pick this</p>`)
    const copy = document.getElementById("copy")!
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(select(copy.firstChild!, 5, 9))

    expect(createAnchor(selection)).toMatchObject({ kind: "text", exact: "this", prefix: "Pick " })
  })

  it("detaches when the text changed", () => {
    page(`<p id="copy">Old words</p>`)
    const copy = document.getElementById("copy")!
    place(copy, { left: 0, top: 0, width: 100, height: 20 })
    const anchor = createAnchor(select(copy.firstChild!, 0, 3))

    copy.textContent = "New words"
    expect(resolveAnchor(anchor)).toEqual({ detached: true })
  })
})

describe("ambiguous and clipped anchors", () => {
  it("detaches an element anchor whose selector names more than one element", () => {
    page(`<p class="a">One</p><p class="b">Two</p>`)
    for (const element of document.querySelectorAll("p")) place(element, { left: 0, top: 0, width: 10, height: 10 })
    expect(resolveAnchor({ kind: "element", selector: "p", x: 0, y: 0 })).toEqual({ detached: true })
    expect(resolveAnchor({ kind: "area", selector: "p", x: 0, y: 0, width: 100, height: 100 })).toEqual({ detached: true })
    expect(resolveAnchor({ kind: "image", selector: "p", x: 0, y: 0 })).toEqual({ detached: true })
  })

  it("tries every element of a text selector and takes the one that holds the quote", () => {
    page(`<p>Nothing here</p><p>Look: the quick fox</p>`)
    for (const element of document.querySelectorAll("p")) place(element, { left: 5, top: 5, width: 100, height: 10 })
    const position = resolveAnchor({ kind: "text", selector: "p", exact: "quick fox", prefix: "the ", suffix: "" })
    expect(resolved(position).element).toBe(document.querySelectorAll("p")[1])
  })

  it("reads a shared highlight container once per pass and finds new offsets after edits", () => {
    page(`<main>🦊 the <b>quick</b> fox sleeps. Go now. Go now.</main>`)
    const main = document.querySelector("main")!
    const reads = vi.spyOn(main, "childNodes", "get")
    const rangeFor = createRangeResolver()
    const quote = { kind: "text", selector: "main", exact: "quick fox", prefix: "the ", suffix: " sleeps" } as const
    const range = rangeFor(quote)!
    expect(rangeFor({ ...quote, exact: "Go", prefix: "", suffix: " now." })).toBeUndefined()
    expect(reads).toHaveBeenCalledTimes(1)
    expect(range.toString()).toBe("quick fox")
    expect(range.startContainer).toBe(main.querySelector("b")!.firstChild)
    expect(range.startOffset).toBe(0)
    expect(range.endOffset).toBe(4)

    main.textContent = "🦊 the quicker fox sleeps."
    const updated = createRangeResolver()(quote)!
    expect(updated.toString()).toBe("quicker fox")
    expect(updated.startOffset).toBe(7)
    expect(updated.endOffset).toBe(18)
  })

  it("resolves many anchors in one pass as it does one at a time", () => {
    page(`<main><p>Nothing here</p><p>Look: the quick fox</p><p>Go now.</p><p>Go now.</p></main>`)
    for (const element of document.querySelectorAll("p")) place(element, { left: 5, top: 5, width: 100, height: 10 })
    const anchors = [
      { kind: "text", selector: "body", exact: "quick fox", prefix: "the ", suffix: "" },
      { kind: "text", selector: "p", exact: "quick fox", prefix: "the ", suffix: "" },
      { kind: "text", selector: "body", exact: "Go", prefix: "", suffix: " now." },
      { kind: "text", selector: "body", exact: "missing", prefix: "", suffix: "" },
      { kind: "element", selector: "main", x: 500, y: 500 },
      { kind: "page" },
    ] as const
    const entries = anchors.map((anchor, index) => [`a${index}`, anchor] as const)
    for (const element of [document.body, document.querySelector("main")!]) place(element, { left: 0, top: 0, width: 200, height: 100 })
    const positions = resolveAnchors(entries)
    expect([...positions.keys()]).toEqual(entries.map(([key]) => key))
    for (const [key, anchor] of entries) expect(positions.get(key)).toEqual(resolveAnchor(anchor))
    expect(positions.get("a0")).toMatchObject({ detached: false, kind: "text" })
    expect(positions.get("a2")).toEqual({ detached: true })
    expect(positions.get("a3")).toEqual({ detached: true })
  })

  it("keeps each inline element's own box when a shadow tree has no block ancestor", () => {
    page('<div id="host"></div>')
    const shadow = document.getElementById("host")!.attachShadow({ mode: "open" })
    shadow.innerHTML = '<span id="outer" style="display:inline">One<span id="inner" style="display:inline">Two</span></span>'
    place(shadow.getElementById("outer")!, { left: 0, top: 0, width: 200, height: 20 })
    place(shadow.getElementById("inner")!, { left: 0, top: 0, width: 40, height: 20 })
    const entries = [
      ["outer", { kind: "text", selector: "#outer", exact: "One", prefix: "", suffix: "Two" }],
      ["inner", { kind: "text", selector: "#inner", exact: "Two", prefix: "", suffix: "" }],
    ] as const
    const positions = resolveAnchors(entries, shadow)
    expect(resolved(positions.get("inner")!).x).toBe(48)
    expect(positions.get("inner")).toEqual(resolveAnchor(entries[1][1], shadow))
  })

  it("caches selector lookups, geometry, computed styles, and ancestor clips per resolveAnchors pass including shadow DOM", () => {
    page(`<main id="outer" style="overflow: hidden"><div id="mid"><section id="host"></section></div></main>`)
    const outer = document.getElementById("outer")!
    const mid = document.getElementById("mid")!
    const host = document.getElementById("host")!
    const shadow = host.attachShadow({ mode: "open" })
    shadow.innerHTML = `<div id="wrap"><p id="para"><span id="s1">Alpha</span> <span id="s2">Beta</span></p><button id="b1">One</button><button id="b2">Two</button></div>`
    const wrap = shadow.getElementById("wrap")!
    const para = shadow.getElementById("para")!
    const s1 = shadow.getElementById("s1")!
    const s2 = shadow.getElementById("s2")!
    const b1 = shadow.getElementById("b1")!
    const b2 = shadow.getElementById("b2")!
    s1.style.display = "inline"
    s2.style.display = "inline"
    para.style.display = "block"
    place(outer, { left: 0, top: 0, width: 200, height: 100 })
    place(mid, { left: 0, top: 0, width: 200, height: 100 })
    place(host, { left: 0, top: 0, width: 200, height: 100 })
    place(wrap, { left: 0, top: 0, width: 200, height: 100 })
    place(para, { left: 0, top: 0, width: 120, height: 20 })
    place(s1, { left: 0, top: 0, width: 50, height: 20 })
    place(s2, { left: 60, top: 0, width: 50, height: 20 })
    place(b1, { left: 10, top: 20, width: 40, height: 20 })
    place(b2, { left: 260, top: 20, width: 40, height: 20 })

    const entries = [
      ["t1", { kind: "text", selector: "#s1", exact: "Alpha", prefix: "", suffix: "" }],
      ["t2", { kind: "text", selector: "#s2", exact: "Beta", prefix: "", suffix: "" }],
      ["t3", { kind: "text", selector: "#para", exact: "Alpha", prefix: "", suffix: " Beta" }],
      ["t4", { kind: "text", selector: "#para", exact: "Beta", prefix: "Alpha ", suffix: "" }],
      ["b1", { kind: "element", selector: "#b1", x: 500, y: 500 }],
      ["b2", { kind: "element", selector: "#b2", x: 500, y: 500 }],
    ] as const

    const gcs = vi.spyOn(window, "getComputedStyle")
    const qsa = vi.spyOn(shadow, "querySelectorAll")
    const pass1 = resolveAnchors(entries, shadow)
    const ancestorStyleCalls = gcs.mock.calls.filter(([el]) => el === outer || el === host || el === wrap).length
    expect(ancestorStyleCalls).toBe(3)
    expect(qsa.mock.calls.filter(([sel]) => sel === "#para")).toHaveLength(1)
    gcs.mockRestore()
    qsa.mockRestore()

    for (const [key, anchor] of entries) expect(pass1.get(key)).toEqual(resolveAnchor(anchor, shadow))
    expect(resolved(pass1.get("b1")!).clipped).toBe(false)
    expect(resolved(pass1.get("b2")!).clipped).toBe(true)

    place(b2, { left: 50, top: 20, width: 40, height: 20 })
    const pass2 = resolveAnchors(entries, shadow)
    expect(resolved(pass2.get("b2")!).clipped).toBe(false)
    expect(resolved(resolveAnchor(entries[5][1], shadow)).clipped).toBe(false)
  })

  it.each([
    "<p>Go now.</p><p>Go now.</p>",
    "<p>Go now. Go now.</p><p>Go now.</p>",
  ])("detaches equally matching quotes across elements: %s", (html) => {
    page(html)
    for (const element of document.querySelectorAll("p")) place(element, { left: 5, top: 5, width: 100, height: 10 })
    expect(resolveAnchor({ kind: "text", selector: "p", exact: "Go", prefix: "", suffix: " now." })).toEqual({ detached: true })
  })

  it("marks a spot that a scroll container clips", () => {
    page(`<div id="list" style="overflow: auto"><div id="row"></div></div>`)
    const list = document.getElementById("list")!
    const row = document.getElementById("row")!
    place(list, { left: 0, top: 0, width: 200, height: 100 })
    place(row, { left: 0, top: 0, width: 200, height: 40 })
    const anchor = createAnchor(row)
    expect(resolved(resolveAnchor(anchor)).clipped).toBe(false)

    place(row, { left: 0, top: -300, width: 200, height: 40 })
    expect(resolved(resolveAnchor(anchor)).clipped).toBe(true)
  })

  it("keeps a quote in a scroll container visible though its pin sits in the gutter outside it", () => {
    page(`<pre id="code" style="overflow: auto"><code id="line">const answer = 42</code></pre>`)
    place(document.getElementById("code")!, { left: 0, top: 0, width: 200, height: 40 })
    place(document.getElementById("line")!, { left: 0, top: 0, width: 200, height: 20 })
    const anchor = { kind: "text" as const, selector: "#line", exact: "answer", prefix: "const ", suffix: " = 42" }
    expect(resolved(resolveAnchor(anchor)).clipped).toBe(false)

    place(document.getElementById("line")!, { left: 0, top: -300, width: 200, height: 20 })
    expect(resolved(resolveAnchor(anchor)).clipped).toBe(true)
  })

  it("does not mark a spot as clipped when no ancestor clips", () => {
    page(`<div id="box"><div id="row"></div></div>`)
    place(document.getElementById("box")!, { left: 0, top: 0, width: 10, height: 10 })
    place(document.getElementById("row")!, { left: 0, top: 500, width: 200, height: 40 })
    expect(resolved(resolveAnchor({ kind: "element", selector: "#row", x: 0, y: 0 })).clipped).toBe(false)
  })
})

describe("quote matching", () => {
  function quote(text: string, anchor: { exact: string, prefix: string, suffix: string }) {
    page(`<p id="copy">${text}</p>`)
    place(document.getElementById("copy")!, { left: 0, top: 0, width: 100, height: 20 })
    return resolveAnchor({ kind: "text", selector: "#copy", ...anchor })
  }

  it("finds a quote that occurs once, even when the text around it changed", () => {
    expect(quote("A whole new sentence with fox in it.", { exact: "fox", prefix: "the quick ", suffix: " jumps" }).detached).toBe(false)
  })

  it("detaches a short word that now occurs only elsewhere and more than once", () => {
    const position = quote("Admit it. Permit it. Submit it.", { exact: "it", prefix: "Ship ", suffix: " today" })
    expect(position).toEqual({ detached: true })
  })

  it("accepts a repeated quote when enough of its context still matches", () => {
    const position = quote("Go now. Stop now. Go later.", { exact: "Go", prefix: "now. Stop now. ", suffix: " later." })
    expect(resolved(position).x).toBe(108)
    expect(position.detached).toBe(false)
  })

  it("detaches repeated quotes with identical qualifying context", () => {
    expect(quote("Go now. Go now.", { exact: "Go", prefix: "", suffix: " now." })).toEqual({ detached: true })
  })

  it("detaches a repeated quote that has no context to tell the copies apart", () => {
    expect(quote("Go. Go. Go.", { exact: "Go", prefix: "", suffix: "" })).toEqual({ detached: true })
  })
})

describe("configured root boundaries", () => {
  it.each(["element", "shadow"])("rejects elements and selections outside an %s root", kind => {
    page('<main><p id="inside">Inside</p></main><p id="outside">Outside</p>')
    const host = document.querySelector("main")!
    const root = kind === "shadow" ? host.attachShadow({ mode: "open" }) : host
    if (kind === "shadow") root.append(document.getElementById("inside")!)
    const outside = document.getElementById("outside")!
    const inside = root.querySelector("p")!
    expect(() => createAnchor(outside, { root })).toThrowError(expect.objectContaining({ code: "COMMENTS_R0001" }))
    const range = document.createRange()
    range.selectNodeContents(outside)
    expect(() => createAnchor(range, { root })).toThrowError(expect.objectContaining({ code: "COMMENTS_R0001" }))
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(() => createAnchor(selection, { root })).toThrowError(expect.objectContaining({ code: "COMMENTS_R0001" }))
    selection.removeAllRanges()
    expect(createAnchor(inside, { root })).toMatchObject({ kind: "element" })
    range.selectNodeContents(inside)
    expect(createAnchor(range, { root })).toMatchObject({ kind: "text", exact: "Inside" })
  })

  it.each(["host", "ancestor"])("detects clipping through a shadow %s", kind => {
    page('<main><section></section></main>')
    const host = document.querySelector("section")!
    const root = host.attachShadow({ mode: "open" })
    root.innerHTML = '<button id="inside">Inside</button>'
    const inside = root.querySelector("button")!
    const clipper = kind === "host" ? host : document.querySelector("main")!
    clipper.style.overflow = "hidden"
    place(clipper, { left: 0, top: 0, width: 100, height: 100 })
    place(inside, { left: 150, top: 0, width: 20, height: 20 })
    const anchor = createAnchor(inside, { root })
    expect(resolved(resolveAnchor(anchor, root)).clipped).toBe(true)
    place(inside, { left: 0, top: 0, width: 20, height: 20 })
    expect(resolved(resolveAnchor(anchor, root)).clipped).toBe(false)
  })
})

describe("changing views", () => {
  it.each([false, true])("keeps image marks on their source across swaps (replace=%s)", (replace) => {
    const box = { left: 0, top: 0, width: 200, height: 100 }
    const show = (src: string) => {
      if (replace || !document.querySelector("img")) page('<img id="frame" alt="Preview">')
      const image = document.querySelector("img")!
      image.setAttribute("src", src)
      place(image, box)
      return image
    }
    const original = "data:image/png;base64,AAAA"
    const image = show(original)
    const anchors = [createAnchor(image), createAnchor(image, { area: box })]
    expect(JSON.stringify(anchors)).not.toContain(original)
    show("data:image/png;base64,AAAB")
    for (const anchor of anchors) expect(resolveAnchor(anchor)).toEqual({ detached: true })
    const restored = show(original)
    for (const anchor of anchors) expect(resolved(resolveAnchor(anchor)).element).toBe(restored)
  })

  it("checks a view ID on the configured root itself", () => {
    page('<section data-comment-id="first"></section>')
    const root = document.querySelector("section")!
    place(root, { left: 0, top: 0, width: 100, height: 40 })
    const anchor = createAnchor(root, { root })
    root.dataset.commentId = "second"
    expect(resolveAnchor(anchor, root)).toEqual({ detached: true })
    root.dataset.commentId = "first"
    expect(resolved(resolveAnchor(anchor, root)).element).toBe(root)
  })

  it("keeps a control in its view when the framework generates new IDs", () => {
    function show(view: string, id: number) {
      page(`<section data-comment-id="${view}"><button id="v-${id}" data-testid="save"><span>Save</span></button></section>`)
      const label = document.querySelector("span")!
      place(label, { left: 0, top: 0, width: 100, height: 40 })
      return label
    }
    const anchor = createAnchor(show("monthly", 1))
    expect(anchor).toMatchObject({ selector: '[data-comment-id="monthly"] [data-testid="save"] > span' })
    show("yearly", 2)
    expect(resolveAnchor(anchor)).toEqual({ detached: true })
    const restored = show("monthly", 3)
    expect(resolved(resolveAnchor(anchor)).element).toBe(restored)
  })

  it("scopes even a unique control to the view that names it", () => {
    page('<section data-comment-id="first"><button id="save">Save</button></section>')
    const button = document.querySelector("button")!
    place(button, { left: 0, top: 0, width: 100, height: 40 })
    const anchor = createAnchor(button)
    const view = document.querySelector("section")!
    view.dataset.commentId = "second"
    expect(resolveAnchor(anchor)).toEqual({ detached: true })
    view.dataset.commentId = "first"
    expect(resolved(resolveAnchor(anchor)).element).toBe(button)
  })
})

describe("standalone comment anchors", () => {
  it("identifies a repeated quote across nodes without including hidden source in its context", () => {
    const text = new Function(`return (${createCommentText.toString()})()`)() as ReturnType<typeof createCommentText>
    page("<p>Available in Madrid. <style>hidden</style><b>Avail</b>able in Bilbao.</p>")
    const block = document.querySelector("p")!
    const range = document.createRange()
    range.setStart(block.querySelector("b")!.firstChild!, 0)
    range.setEnd(block.lastChild!, 4)
    const quote = text.capture(block, range, { skip: "style" })
    expect(quote).toEqual({ exact: "Available", prefix: "Available in Madrid. ", suffix: " in Bilbao." })
    expect(text.locate(block, quote, { skip: "style" })?.range.startContainer).toBe(range.startContainer)
    expect(text.locate(block, { exact: quote.exact, prefix: "", suffix: "" }, { skip: "style" })).toBeUndefined()
  })

  it("keeps the space after a double-clicked word in the context when the viewer trims its quote", () => {
    page("<p>Available in Madrid. Available in Bilbao.</p>")
    const block = document.querySelector("p")!
    const range = document.createRange()
    range.setStart(block.firstChild!, 0)
    range.setEnd(block.firstChild!, "Available ".length)
    const text = createCommentText()
    const quote = text.capture(block, range, { trim: true })
    expect(quote.exact).toBe("Available")
    expect(quote.suffix).toBe(" in Madrid. Available in Bilbao.")
    expect(text.locate(block, quote)?.range.startOffset).toBe(0)
    expect(text.capture(block, range).exact).toBe("Available ")
  })

  it("keeps the rest of a shortened rendered quote as context", () => {
    page("<p>City: New   York City.</p>")
    const block = document.querySelector("p")!
    const range = document.createRange()
    range.setStart(block.firstChild!, 6)
    range.setEnd(block.firstChild!, 16)
    const quote = createCommentText().capture(block, range, { selectedText: "New York", maxLength: 4, context: 6, trim: true })
    expect(quote).toEqual({ exact: "New ", prefix: "City: ", suffix: "York C" })
  })

  it("looks outside a split paragraph only when allowed and the context is stronger", () => {
    page("<p>First: New York.</p><p>Second: New  York.</p>")
    const block = document.querySelector("p")!
    const quote = { exact: "New York", prefix: "Second: ", suffix: "" }
    const text = createCommentText()
    expect(text.locate(block, quote, { rendered: true })?.range.toString()).toBe("New York")
    const options = { rendered: true, fallback: document.body }
    expect(text.locate(block, quote, options)?.range.toString()).toBe("New  York")
    expect(text.locate(null, quote, options)?.range.toString()).toBe("New  York")
    expect(text.locate(null, quote)).toBeUndefined()
    expect(text.locate(block, { ...quote, prefix: "Other: " }, options)?.range.toString()).toBe("New York")
  })

  it("scores rendered quotes by context even when one match is literal", () => {
    page("<p>First: New York. Second: New  York.</p>")
    const block = document.querySelector("p")!
    const quote = { exact: "New York", prefix: "Second: ", suffix: "" }
    const text = createCommentText()
    expect(text.locate(block, quote)?.range.toString()).toBe("New York")
    expect(text.locate(block, quote, { rendered: true })?.range.toString()).toBe("New  York")
  })

  it("matches the rendered math symbol and its whitespace without taking the k in stock", () => {
    page("<p>stock<math><mi>k</mi><annotation>secret</annotation><mn>2</mn></math></p>")
    const block = document.querySelector("p")!
    const quote = { exact: "𝑘", prefix: "", suffix: "" }
    const text = createCommentText()
    expect(text.locate(block, quote, { skip: "annotation", rendered: true })?.range.startContainer).toBe(block.querySelector("mi")!.firstChild)
    expect(text.locate(block, { ...quote, exact: "𝑘 2" }, { skip: "annotation", rendered: true })?.range.endContainer).toBe(block.querySelector("mn")!.firstChild)
  })

  it("keeps image identity on an area and accepts a point without a rectangle", () => {
    const point = { selector: "img", x: 20, y: 30 }
    expect(createBoxAnchor({ ...point, imageKey: "cover", width: 200, height: 300 })).toEqual({ ...point, kind: "image", imageKey: "cover", width: 200, height: 300 })
    expect(createBoxAnchor({ ...point, image: true })).toEqual({ ...point, kind: "image" })
  })
})

it("takes the image identity at the start of a drawing even after the surface changes", () => {
  page('<img src="first.png">')
  const image = document.querySelector("img")!
  place(image, { left: 5, top: 10, width: 100, height: 100 })
  const targets = createCommentTargets()
  const held = targets.strokeTarget(image, image)!
  image.src = "next.png"
  expect(held.imageKey).not.toBe(targets.imageKey(image))
  expect(targets.containsArea(held.rect, 5, 10, 105, 110)).toBe(true)
  expect(targets.containsArea(held.rect, 5, 10, 113, 120)).toBe(false)
})
