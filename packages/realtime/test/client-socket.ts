export class FakeSocket {
  static readonly OPEN = 1
  static sockets: FakeSocket[] = []
  readonly OPEN = 1
  readyState = 0
  binaryType = "blob"
  onopen?: () => void
  onmessage?: (event: { data: ArrayBuffer }) => void
  onclose?: (event: { code: number, reason: string }) => void
  onerror?: () => void
  constructor(readonly url: string) {
    FakeSocket.sockets.push(this)
  }

  send() {}
  close() {}
  open() {
    this.readyState = 1
    this.onopen?.()
  }

  receive(bytes: Uint8Array) {
    this.onmessage?.({ data: bytes.slice().buffer })
  }
}
