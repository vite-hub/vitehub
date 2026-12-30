// @vitest-environment happy-dom

import { renderToString } from "@vue/server-renderer";
import { criticCss, typesetCss } from "comark-ui";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createSSRApp, h } from "vue";

import { Markdown } from "../src/components/markdown.ts";
import { mountTest, useBodyCleanup } from "./support/dom.ts";

type Root = Document | ShadowRoot;
const css = typesetCss + criticCss;
const parsed = (title: string) => ({ nodes: [["typeset-styles", {}], ["h1", {}, title]] });

function styles(root: Root) {
  const texts = [...root.querySelectorAll("style[data-comark-typeset]")].map(element => element.textContent.length);
  return { elements: texts.length, withCss: texts.filter(length => length > 0).length, sheets: root.adoptedStyleSheets.length };
}

async function open(root: Root, title: string) {
  const host = root === document ? document.body : root;
  const wrapper = mountTest(Markdown, { attachTo: host.appendChild(document.createElement("div")), props: { value: parsed(title) as never } });
  await vi.waitFor(() => expect(wrapper.find("h1").exists()).toBe(true), { timeout: 15_000 });
  return wrapper;
}

describe("Markdown styles", { timeout: 60_000 }, () => {
  beforeEach(() => {
    document.adoptedStyleSheets = [];
  });

  it("keeps the CSS in one document of a page, and in one sheet for the others, also after the first one unmounts", async () => {
    useBodyCleanup();
    const documents = [];
    for (let index = 0; index < 5; index++) documents.push(await open(document, `Message ${index}`));
    expect(styles(document)).toEqual({ elements: 5, withCss: 1, sheets: 1 });

    documents[0]!.unmount();
    expect(styles(document)).toEqual({ elements: 4, withCss: 0, sheets: 1 });
    for (const wrapper of documents.slice(1)) wrapper.unmount();
    expect(styles(document).elements).toBe(0);
  });

  it("shares the CSS inside each shadow root", async () => {
    useBodyCleanup();
    const roots = [0, 1].map(() => document.body.appendChild(document.createElement("div")).attachShadow({ mode: "open" }));
    for (const root of roots) for (const title of ["One", "Two", "Three"]) await open(root, title);
    expect(roots.map(styles)).toEqual([{ elements: 3, withCss: 1, sheets: 1 }, { elements: 3, withCss: 1, sheets: 1 }]);
    expect(styles(document).sheets).toBe(0);
  });

  it("renders the CSS in every document of a server render, and hydrates it", async () => {
    useBodyCleanup();
    const app = () => createSSRApp({ render: () => [h(Markdown, { value: parsed("One") as never }), h(Markdown, { value: parsed("Two") as never })] });
    vi.stubGlobal("document", undefined);
    const html = await renderToString(app()).finally(() => vi.unstubAllGlobals());
    expect(html.split(css)).toHaveLength(3);

    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = html;
    const browser = app();
    browser.mount(container);
    onTestFinished(() => browser.unmount());
    await vi.waitFor(() => expect(styles(document)).toEqual({ elements: 2, withCss: 1, sheets: 1 }), { timeout: 15_000 });
    expect(container.querySelectorAll("h1")).toHaveLength(2);
  });
});
