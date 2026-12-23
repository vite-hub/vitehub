declare const document: {
  createElement: (tag: "div") => Element & { innerHTML: string, textContent: string | null }
}

declare const window: EventTarget
