// @vitest-environment happy-dom
import { Editor } from "@tiptap/core"
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition } from "@tiptap/y-tiptap"
import { expect, it, onTestFinished } from "vitest"
import { effectScope } from "vue"
import * as Y from "yjs"

import { realtimeDocumentLayout } from "../src/layout.ts"
import { useRealtimeTiptap, ySyncPluginKey } from "../dist/vue.js"

it("exports the sync key of the bundled y-tiptap, so an app can follow remote changes", () => {
  const scope = effectScope()
  const realtime = scope.run(() => useRealtimeTiptap("pages", "page.md", { identity: null, local: true }))!
  const editor = new Editor({ element: document.createElement("div"), extensions: realtime.extensions.value })
  const peer = new Y.Doc()
  onTestFinished(() => {
    editor.destroy()
    scope.stop()
    peer.destroy()
  })
  editor.commands.insertContent("hello")
  const origins: unknown[] = []
  editor.on("update", ({ transaction }) => origins.push(transaction.getMeta(ySyncPluginKey)?.isChangeOrigin))
  const before = ySyncPluginKey.getState(editor.state)!
  const position = absolutePositionToRelativePosition(3, before.type, before.binding.mapping)

  Y.applyUpdate(peer, Y.encodeStateAsUpdate(realtime.document.value!))
  const paragraph = peer.getXmlFragment(realtimeDocumentLayout.body).get(0) as Y.XmlElement
  const text = paragraph.get(0) as Y.XmlText
  text.insert(0, "oh ")
  Y.applyUpdate(realtime.document.value!, Y.encodeStateAsUpdate(peer))

  expect(editor.getText()).toBe("oh hello")
  const after = ySyncPluginKey.getState(editor.state)!
  expect(relativePositionToAbsolutePosition(after.doc, after.type, position, after.binding.mapping)).toBe(6)
  editor.commands.insertContent("!")
  expect(origins).toEqual([true, undefined])
})
