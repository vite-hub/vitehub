import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { svelte } from "@sveltejs/vite-plugin-svelte"
import vue from "@vitejs/plugin-vue"
import { chromium } from "playwright-core"
import { createServer } from "vite"
import { usedLogEntries } from "./steps/quiet.mjs"
import { generate } from "./generate.ts"

const reference = "vue"
const modes = ["client", "ssr"]
const fields = ["tree", "accessibility", "focus", "styles", "forms", "resources"]
const root = fileURLToPath(new URL("./", import.meta.url))
const desktop = { height: 700, width: 1000 }
const mobile = { height: 700, width: 390 }
const engines = { "comments/core": "comments-core", diffs: "diffs", "file-tree": "file-tree", highlight: "highlight", "diffs/core": "diffs-core", editor: "editor", "editor/core": "editor-core", "file-tree/core": "file-tree-core", headless: "headless", "highlight/core": "highlight-core", "markdown": "markdown", "markdown/core": "markdown-core", "markdown/string-core": "markdown-string-core", "message-parts": "message-parts", "motion": "motion" }
const tabs = [1, 2].map(turn => ({ name: `Tab ${turn}`, run: page => page.keyboard.press("Tab") }))

const serverRendered = {
  markdown: {
    html: '<h2 id="deploy-notes"',
    exceptions: { svelte: "The Svelte string renderer parses in an $effect, which does not run on the server, so it sends the source until it mounts." },
  },
}

const ported = generate()
const { positionals: named, values: { shard } } = parseArgs({ allowPositionals: true, options: { shard: { type: "string", default: "1/1" } } })
const [shardIndex, shardCount] = shard.split("/").map(Number)
assert.ok(/^\d+\/\d+$/.test(shard) && shardIndex >= 1 && shardIndex <= shardCount, `--shard must look like 1/6, not ${shard}.`)
const known = [...new Set(Object.values(ported).flat())].sort()
const unknown = named.filter(name => !known.includes(name))
assert.ok(!unknown.length, `No port has the example ${unknown.join(", ")}. The ported examples are: ${known.join(", ")}.`)
const examples = (named.length ? named : known).filter((_, index) => index % shardCount === shardIndex - 1)

const vueCompiler = await import(createRequire(new URL("../package.json", import.meta.url)).resolve("vue/compiler-sfc"))
const server = await createServer({
  configFile: false,
  logLevel: "warn",
  oxc: { jsx: { importSource: "react", runtime: "automatic" } },
  plugins: [
    vue({ compiler: vueCompiler }),
    svelte({ configFile: false }),
    {
      name: "frameworks-server-html",
      configureServer(dev) {
        dev.middlewares.use(async (request, response, next) => {
          const url = new URL(request.url, "http://localhost")
          if (url.pathname !== "/" || url.searchParams.get("mode") !== "ssr") return next()
          try {
            const { render } = await dev.ssrLoadModule("/server.ts")
            const body = await render(url.searchParams.get("framework"), url.searchParams.get("example"))
            const page = await dev.transformIndexHtml(request.url, readFileSync(`${root}index.html`, "utf8"))
            response.setHeader("content-type", "text/html").end(page.replace("<!--ssr-->", () => body))
          } catch (error) {
            next(error)
          }
        })
      },
    },
  ],
  cacheDir: `${root}node_modules/.vite`,
  resolve: { alias: [{ find: /^@vite-hub\/ui\/comment-marks\.css$/, replacement: `${root}../comment-marks.css` }, ...Object.entries(engines).map(([name, file]) => ({ find: new RegExp(`^@vite-hub/ui/${name}$`), replacement: `${root}../src/${file}.ts` })), { find: "@vite-hub/blob/client", replacement: `${root}blob-client.ts` }], dedupe: ["@ui-sdk/core", "@tiptap/core", "@tiptap/pm", "@tiptap/starter-kit"] },
  root,
  ssr: { noExternal: [/^@ui-sdk\//] },
  server: { fs: { strict: false }, host: "127.0.0.1", port: 0 },
})
await server.listen()
const browser = await chromium.launch()
after(async () => {
  await browser.close()
  await server.close()
})
const base = server.resolvedUrls.local[0]

async function stepsOf(example) {
  const file = new URL(`./steps/${example}.mjs`, import.meta.url)
  const steps = existsSync(file) ? await import(file) : { default: tabs }
  return [{ ready: steps.ready, served: steps.served, steps: steps.default, viewport: desktop, width: "" }, ...(steps.mobile ? [{ ready: steps.ready, served: steps.served, steps: steps.mobile, viewport: mobile, width: ", mobile width" }] : [])]
}

function trackResources() {
  const queries = new Map()
  const observers = new Set()
  const pointers = new Set()
  const { addEventListener, removeEventListener } = EventTarget.prototype
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (this === window && type === "pointermove") pointers.add(listener)
    if (this instanceof MediaQueryList) queries.set(this, (queries.get(this) ?? new Set()).add(listener))
    return addEventListener.call(this, type, listener, options)
  }
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    if (this === window && type === "pointermove") pointers.delete(listener)
    if (this instanceof MediaQueryList) queries.get(this)?.delete(listener)
    return removeEventListener.call(this, type, listener, options)
  }
  window.ResizeObserver = class extends ResizeObserver {
    observe(target, options) {
      observers.add(this)
      super.observe(target, options)
    }

    disconnect() {
      observers.delete(this)
      super.disconnect()
    }
  }
  window.frameworkResources = () => [
    `media query listeners: ${[...queries.values()].reduce((sum, listeners) => sum + listeners.size, 0)}`,
    `resize observers: ${observers.size}`,
    `window pointermove listeners: ${pointers.size}`,
  ]
}

async function settle(page) {
  await page.evaluate(async () => {
    const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))))
    const moving = () => document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity && animation.playState !== "finished")
    for (let quiet = 0, turn = 0; quiet < 3 && turn < 60; turn += 1) {
      await frames()
      const animations = moving()
      quiet = animations.length ? 0 : quiet + 1
      await Promise.all(animations.map(animation => animation.finished.catch(() => {})))
    }
  })
}

function readPage() {
  const references = new Set(["id", "for", "aria-controls", "aria-labelledby", "aria-describedby", "aria-owns", "aria-activedescendant", "popovertarget"])
  const ids = new Map()
  const token = (id) => {
    if (!ids.has(id)) ids.set(id, `id-${ids.size + 1}`)
    return ids.get(id)
  }
  for (const animation of document.getAnimations()) {
    if (animation.effect?.getComputedTiming().iterations !== Infinity) continue
    animation.pause()
    animation.currentTime = 0
  }
  // Comark UI marks Markdown roots that share a stylesheet. Compare the computed styles below.
  const attributes = element => [...element.attributes]
    .filter(({ name, value }) => !(name === "data-comark-typeset-root" && value === "" && element.dataset.slot === "markdown"))
    .filter(({ name }) => name !== "data-v-app" && name !== "value" && name !== "checked").concat("value" in element && typeof element.value === "string" && element.localName !== "button" ? [{ name: "value", value: element.value }] : [], element.checked === true ? [{ name: "checked", value: "" }] : [])
    .map(({ name, value }) => {
      if (references.has(name)) return [name, value.split(/\s+/).filter(Boolean).map(token).join(" ")]
      if (name === "style") return [name, [...element.style].map(property => `${property}: ${element.style.getPropertyValue(property)}`).sort().join("; ")]
      if (name === "class") return [name, [...element.classList].sort().join(" ")]
      return [name, value]
    })
    .filter(([name, value]) => !(name === "class" && !value) && !(name === "style" && !value))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => (value === "" ? name : `${name}="${value}"`))
  const lines = []
  const walk = (node, depth) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.nodeValue.replace(/\s+/g, " ").trim()
        if (text) lines.push(`${"  ".repeat(depth)}"${text}"`)
      } else if (child.nodeType === Node.ELEMENT_NODE && !["SCRIPT", "STYLE", "LINK", "VITE-ERROR-OVERLAY"].includes(child.tagName)) {
        lines.push(`${"  ".repeat(depth)}<${[child.localName, ...attributes(child)].join(" ")}>`)
        if (child.shadowRoot) {
          lines.push(`${"  ".repeat(depth + 1)}#shadow-root`)
          walk(child.shadowRoot, depth + 2)
        }
        if (child.localName !== "svg" && child.localName !== "textarea") walk(child, depth + 1)
      }
    }
  }
  walk(document.body, 0)
  const seen = new Map()
  const styles = {}
  for (const element of document.querySelectorAll("[data-slot]")) {
    const slot = element.dataset.slot
    seen.set(slot, (seen.get(slot) ?? 0) + 1)
    const computed = getComputedStyle(element)
    styles[`${slot} ${seen.get(slot)}`] = Object.fromEntries([...computed].filter(name => !name.startsWith("--")).map(name => [name, computed.getPropertyValue(name)]))
  }
  const active = document.activeElement
  const focus = !active || active === document.body ? "(body)" : `<${[active.localName, ...attributes(active)].join(" ")}>`
  const forms = [...document.forms].flatMap(form => [...new FormData(form)].map(([name, value]) => `${form.getAttribute("aria-label")}: ${name}=${value}`))
  return { focus, forms, resources: window.frameworkResources(), styles, tree: lines }
}

async function run(framework, example, mode, { ready, served = [], steps: script, viewport } = { steps: [], viewport: desktop }) {
  const context = await browser.newContext({ reducedMotion: "reduce", viewport })
  const page = await context.newPage()
  await page.addInitScript(trackResources)
  const logs = []
  page.on("console", message => ["warning", "error"].includes(message.type()) && logs.push(`${message.type()}: ${message.text()}`))
  page.on("pageerror", error => logs.push(`page error: ${error.message}`))
  const url = `${base}?framework=${framework}&example=${example}&mode=${mode}`
  if (mode === "ssr") {
    const html = await (await context.request.get(url, { timeout: 120_000 })).text()
    assert.match(html, /<div id="app">[^]*data-slot="example-/, `${framework} sent no server HTML for ${example}`)
    const rendered = serverRendered[example]
    if (rendered && !rendered.exceptions[framework]) assert.ok(html.includes(rendered.html), `${framework} sent the first server HTML of ${example} without ${rendered.html}`)
    for (const text of served) assert.ok(html.includes(text), `${framework} sent no "${text}" in the server HTML for ${example}`)
  }
  await page.goto(url)
  await page.waitForFunction(() => window.frameworks?.ready, undefined, { timeout: 120_000 }).catch(() => assert.fail(`${framework} did not mount ${example} (${mode}):\n  ${logs.join("\n  ")}`))
  const read = async () => {
    await settle(page)
    return { accessibility: (await page.locator("body").ariaSnapshot()).split("\n"), ...await page.evaluate(readPage) }
  }
  const record = async (step) => {
    let reading = await read()
    for (let turn = 0; turn < 20; turn += 1) {
      const next = await read()
      if (isDeepStrictEqual(reading, next)) break
      reading = next
    }
    return { step, ...reading }
  }
  await ready?.(page).catch(() => assert.fail(`${framework} never finished loading ${example} (${mode}):\n  ${logs.join("\n  ")}`))
  await page.waitForLoadState("networkidle")
  const steps = [await record("load")]
  const hydration = [...logs]
  for (const { name, run: act } of script) {
    await act(page)
    steps.push(await record(name))
  }
  return { errors: logs.slice(hydration.length).filter(line => !line.startsWith("warning: ")), logs: hydration, page, steps }
}

function compare(expected, actual) {
  if (Array.isArray(expected)) {
    const length = Math.max(expected.length, actual.length)
    return Array.from({ length }, (_, line) => (expected[line] === actual[line] ? null : `line ${line + 1}: ${reference} ${expected[line] ?? "(none)"} | port ${actual[line] ?? "(none)"}`)).filter(Boolean)
  }
  if (typeof expected === "string") return expected === actual ? [] : [`${reference} ${expected} | port ${actual}`]
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].flatMap((part) => {
    if (!expected[part] || !actual[part]) return [`${part}: only in ${expected[part] ? reference : "the port"}`]
    return Object.keys(expected[part]).filter(name => expected[part][name] !== actual[part][name]).map(name => `${part}: ${name}: ${reference} ${expected[part][name]} | port ${actual[part][name]}`)
  })
}

function differences(expected, actual) {
  return expected.flatMap((step, position) => fields.flatMap(field => compare(step[field], actual[position][field]).map(detail => ({ detail, field, step: step.step }))))
}

const scripts = Object.fromEntries(await Promise.all(examples.map(async example => [example, await stepsOf(example)])))
const allowed = JSON.parse(readFileSync(new URL("./allowed-differences.json", import.meta.url), "utf8"))
const used = new Set()
const covers = (item, example) => !item.example || [item.example].flat().includes(example)
const unexpectedLogs = (framework, example, logs) => logs.filter((log) => {
  const entry = allowed.find(item => item.field === "logs" && covers(item, example) && item.framework === framework && log.includes(item.match))
  if (entry) used.add(entry)
  return !entry
})
const show = list => list.slice(0, 40).map(({ step, field, detail }) => `  [${step}] ${field}: ${detail}`).join("\n") + (list.length > 40 ? `\n  and ${list.length - 40} more` : "")

const idle = ["media query listeners: 0", "resize observers: 0", "window pointermove listeners: 0"]

for (const example of examples) {
  const frameworks = Object.keys(ported).filter(port => ported[port].includes(example))
  for (const [mode, script] of modes.flatMap(mode => scripts[example].map(script => [mode, script]))) {
    test(`${example}, ${mode}${script.width}: ${frameworks.join(" and ")} match ${reference}`, async () => {
      const [expected, ...actuals] = await Promise.all([reference, ...frameworks].map(framework => run(framework, example, mode, script)))
      const failures = []
      const leftover = (framework, match) => {
        const entry = allowed.find(item => covers(item, example) && item.framework === framework && item.field === "unmount" && item.match === match)
        if (entry) used.add(entry)
        return entry
      }
      try {
        if (mode === "ssr") assert.deepEqual(unexpectedLogs(reference, example, expected.logs), [], `${reference} logged during hydration`)
        if (expected.errors.length) failures.push(`${reference} logged an error after load:\n  ${expected.errors.join("\n  ")}`)
        for (const [position, framework] of frameworks.entries()) {
          const actual = actuals[position]
          if (actual.errors.length) failures.push(`${framework} logged an error after load:\n  ${actual.errors.join("\n  ")}`)
          const logs = mode === "ssr" ? unexpectedLogs(framework, example, actual.logs) : []
          if (logs.length) failures.push(`${framework} logged during hydration:\n  ${logs.join("\n  ")}`)
          const entries = field => allowed.filter(item => covers(item, example) && item.framework === framework && item.field === field)
          const moved = (step, field, line, wanted) => {
            if (wanted === undefined || line === wanted) return line
            const entry = entries(field).find(item => item.port !== undefined && (!item.step || item.step === step) && wanted.replace(item.reference, item.port) === line)
            if (!entry) return line
            used.add(entry)
            return wanted
          }
          const accepted = (field, step, match) => {
            const entry = entries(field).find(item => (!item.step || item.step === step) && item.match === match)
            if (entry) used.add(entry)
            return entry
          }
          const normalized = actual.steps.map((step, index) => ({
            ...step,
            accessibility: step.accessibility.map((line, row) => moved(step.step, "accessibility", line, expected.steps[index].accessibility[row])),
            focus: moved(step.step, "focus", step.focus, expected.steps[index].focus),
            resources: step.resources.map((line, row) => line !== expected.steps[index].resources[row] && accepted("resources", step.step, line) ? expected.steps[index].resources[row] : line),
            styles: Object.fromEntries(Object.entries(step.styles).map(([part, values]) => {
              const base = expected.steps[index]?.styles[part]
              if (!base) return [part, values]
              return [part, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value !== base[name] && accepted("styles", step.step, name) ? base[name] : value]))]
            })),
            tree: step.tree.map((line, row) => {
              const base = expected.steps[index]?.tree[row]?.match(/ style="([^"]*)"/)?.[1].split("; ") ?? []
              const styled = line.replace(/ style="([^"]*)"/, (_, value) => {
                const declarations = value.split("; ").filter(declaration => base.includes(declaration) || !accepted("tree", step.step, declaration.split(": ")[0]))
                return declarations.length ? ` style="${declarations.join("; ")}"` : ""
              })
              if (styled.trimStart().startsWith("<option selected ") && !expected.steps[index]?.tree[row]?.includes(" selected ")) return accepted("tree", step.step, "option selected") ? styled.replace(" selected ", " ") : styled
              if (!styled.trimStart().startsWith("<svg ")) return moved(step.step, "tree", styled, expected.steps[index].tree[row])
              return styled.replace(/ class="([^"]*)"/, (_, value) => {
                const classes = value.split(" ").filter(token => !accepted("tree", step.step, token))
                return classes.length ? ` class="${classes.join(" ")}"` : ""
              })
            }),
          }))
          const unexpected = differences(expected.steps, normalized)
          if (unexpected.length) failures.push(`${framework} differs from ${reference} in ${unexpected.length} places. Fix the port, or add the difference to allowed-differences.json with a reason:\n${show(unexpected)}`)
        }
        for (const [position, { page }] of [expected, ...actuals].entries()) {
          const left = await page.evaluate(() => {
            window.frameworks.unmount()
            return window.frameworkResources()
          })
          const framework = [reference, ...frameworks][position]
          const kept = left.filter((entry, line) => entry !== idle[line] && !leftover(framework, entry))
          if (kept.length) failures.push(`${framework} did not remove these when it unmounted ${example}: ${left.join(", ")}`)
        }
      } finally {
        await Promise.all([expected, ...actuals].map(({ page }) => page.context().close()))
      }
      assert.ok(!failures.length, failures.join("\n\n"))
    })
  }
}

test("the server renders without loading the whole Lucide icon set", () => {
  const icons = new Set()
  for (const id of server.environments.ssr.moduleGraph.idToModuleMap.keys()) {
    const name = id.match(/\/@lucide\/svelte\/dist\/icons\/([^.?/]+)/)?.[1]
    if (name) icons.add(name)
  }
  assert.ok(icons.size < 100, `The server loaded ${icons.size} distinct Lucide icons. Import each icon from "@lucide/svelte/icons/<name>", not from "@lucide/svelte": the root file loads every icon, and on a loaded machine that passes the 120 s page timeout.`)
})

if (!named.length) {
  test("each allowed difference still happens", () => {
    const ranEvery = entry => shardCount === 1 || (entry.example && [entry.example].flat().every(example => examples.includes(example)))
    const stale = allowed.filter(entry => ranEvery(entry) && !used.has(entry) && !usedLogEntries.has(JSON.stringify(entry)))
    assert.ok(!stale.length, `These allowed differences no longer happen. Remove them:\n${JSON.stringify(stale, null, 2)}`)
  })

  test("the check reports a part that lost an attribute, a style, and its name", async () => {
    const [expected, actual] = await Promise.all([run(reference, "button", "client"), run("react", "button", "client")])
    try {
      await actual.page.evaluate(() => {
        const button = document.querySelector('[data-slot="button"]')
        button.removeAttribute("data-variant")
        button.textContent = "Ship"
      })
      const last = expected.steps.slice(-1)
      const broken = [{ step: last[0].step, accessibility: (await actual.page.locator("body").ariaSnapshot()).split("\n"), ...await actual.page.evaluate(readPage) }]
      const found = differences(last, broken)
      assert.deepEqual([...new Set(found.map(difference => difference.field))].sort(), ["accessibility", "styles", "tree"], show(found))
    } finally {
      await Promise.all([expected, actual].map(({ page }) => page.context().close()))
    }
  })
}
