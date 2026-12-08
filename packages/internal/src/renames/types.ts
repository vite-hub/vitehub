export type NumberUnit = "ms" | "s"

export interface RemovedExport {
  kind: "removed-export"
  module: string
  name: string
  fix: string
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

export interface ContextField {
  kind: "context-field"
  module: string
  call: string
  option: string
  from: string
  to?: string
  fix: string
}

export type RenameRow = RemovedExport | RemovedOption | RenamedOption | NumberDuration | RenamedResultField | RenamedErrorCode | RenamedMethod | ContextField
