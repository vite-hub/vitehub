import { expect, it } from "vitest"

import { bytes, readEdits } from "../src/codec.ts"
import { createDocument } from "../src/document.ts"

function thrown(run: () => unknown): unknown {
  try {
    run()
  }
  catch (error) {
    return error
  }
}

it("throws native errors with a stable code and a next step", () => {
  const doc = createDocument("a")
  doc.apply(bytes([["b", 1, 1, "x"]]))
  const behind = createDocument("a")
  behind.apply(bytes([["a", 2, 2, "x"]]))
  const exhausted = createDocument("a")
  exhausted.apply(bytes([["b", 1, Number.MAX_SAFE_INTEGER - 1, "x"]]))

  const cases: [() => unknown, new () => Error, string, string][] = [
    [() => createDocument(""), TypeError, "DOCUMENT_ACTOR_INVALID", "Expected a non-empty actor. "],
    [() => behind.insert(0, "y"), Error, "DOCUMENT_ACTOR_BEHIND", "Missing edits from this actor. "],
    [() => exhausted.insert(0, "y"), RangeError, "DOCUMENT_CLOCK_EXHAUSTED", "Document clock exhausted. "],
    [() => doc.delete(0, 2), RangeError, "DOCUMENT_DELETE_RANGE", "Invalid delete range. "],
    [() => doc.apply(bytes([["b", 1, 1, "y"]])), TypeError, "DOCUMENT_EDIT_CONFLICT", "Conflicting document edit. "],
    [() => doc.apply(bytes([["b", 2, 2, "y", ["b", 1, 5]]])), TypeError, "DOCUMENT_EDIT_INVALID", "Invalid document edit. "],
    [() => doc.insert(2, "y"), RangeError, "DOCUMENT_INSERT_OFFSET", "Invalid insert offset. "],
    [() => doc.insert(0, 1 as unknown as string), TypeError, "DOCUMENT_TEXT_INVALID", "Expected text. "],
    [() => readEdits(new Uint8Array([255])), TypeError, "DOCUMENT_UPDATE_INVALID", "Invalid document update. "],
    [() => readEdits(new Uint8Array([0x53, 1, 4, 0xC0, 0x80, 0])), TypeError, "DOCUMENT_UPDATE_INVALID", "Invalid document update. "],
    [() => doc.apply(bytes([["b", 2, 2, ""]])), TypeError, "DOCUMENT_UPDATE_INVALID", "Invalid document update. "],
    [() => doc.encode({ b: -1 }), TypeError, "DOCUMENT_VECTOR_INVALID", "Invalid state vector. "],
  ]
  for (const [run, kind, code, message] of cases) {
    const error = thrown(run)
    expect(error, code).toMatchObject({ code, name: kind.name, message: expect.stringContaining(message) })
    expect(Object.getPrototypeOf(error), code).toBe(kind.prototype)
  }
})
