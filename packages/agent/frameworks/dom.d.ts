declare const document: EventTarget & {
  createElement: (tag: "div") => Element & { innerHTML: string, textContent: string | null }
}

declare const window: EventTarget
