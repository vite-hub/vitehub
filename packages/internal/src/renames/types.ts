export type NumberUnit = "ms" | "s"

export interface RemovedExport {
  kind: "removed-export"
  module: string
  name: string
  fix: string
  importOnly?: boolean
}

export interface RemovedOption {
  kind: "removed-option"
  module: string
  call: string
  name: string
  fix: string
}

export interface RenamedOption {
  kind: "renamed-option"
  module: string
  call: string
  argument?: number
  from: string
  to: string
}

export interface NumberDuration {
  kind: "number-duration"
  module: string
  call: string
  argument: number
  option?: string
  unit: NumberUnit
  /** The number is the whole argument and the new form is an options object `{ [wrap]: "<duration>" }`. */
  wrap?: string
}

export interface RenamedResultField {
  kind: "renamed-result-field"
  module: string
  use: string
  calls: readonly string[]
  from: string
  to: string
  fix?: string
}

export interface RenamedErrorCode {
  kind: "renamed-error-code"
  module: string
  from: string
  to: readonly string[]
}

export interface RenamedMethod {
  kind: "renamed-method"
  module: string
  receiver: string
  from: string
  to: string
}

export interface RenamedHandleField {
  kind: "renamed-handle-field"
  module: string
  use: string
  receiver: string
  from: string
  to: string
}

/** A method of a context object that no longer exists, such as `browser.run()` in a Browser Definition. `receiver` is a field of the second parameter of the `handler` that `definition` takes. */
export interface RemovedMethod {
  kind: "removed-method"
  module: string
  definition: string
  receiver: string
  name: string
  fix: string
}

export interface ContextField {
  kind: "context-field"
  module: string
  call: string
  option: string
  from: string
  to?: string
  fix: string
}

export interface TupleResult {
  kind: "tuple-result"
  module: string
  use: string
  receiver?: string
  methods?: readonly string[]
}

/** A break that Doctor cannot follow, such as a type change. The migration page lists it. Doctor and the codemod ignore it. */
export interface Note {
  kind: "note"
  module: string
  was: string
  now: string
}

export type RenameRow = Note | RemovedExport | RemovedOption | RenamedOption | NumberDuration | RenamedResultField | RenamedErrorCode | RenamedMethod | RenamedHandleField | ContextField | RemovedMethod | TupleResult
