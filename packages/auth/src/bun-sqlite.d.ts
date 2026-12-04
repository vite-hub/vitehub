declare module "bun:sqlite" {
  export interface Database {
    readonly filename: string
    fileControl(op: number, arg?: ArrayBufferView | number): number
  }
}
