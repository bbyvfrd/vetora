/** The live updates of a page (live.ts), driven by the test in place of the server. */
export class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  /** Every stream opened in the test, oldest first. */
  static opened: FakeEventSource[] = []
  readyState: number = FakeEventSource.CONNECTING
  readonly url: string

  constructor(url: string) {
    super()
    this.url = url
    FakeEventSource.opened.push(this)
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED
  }

  /** The connection stands. */
  connect(): void {
    this.readyState = FakeEventSource.OPEN
    this.dispatchEvent(new Event('open'))
  }

  /** The server names what changed. */
  tell(topic: string): void {
    this.dispatchEvent(new MessageEvent('change', { data: topic }))
  }

  /** The connection is gone; `refused` when the browser will not try again by itself. */
  drop(refused = false): void {
    this.readyState = refused ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING
    this.dispatchEvent(new Event('error'))
  }
}
