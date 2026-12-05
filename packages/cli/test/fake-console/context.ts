export interface FakeApp { id: string, teamId: string, url: string, label: string | null, createdBy: string, createdAt: number, publicKey: string | null, keyVariable: string | null }

export interface FakeConsoleOptions { accountWide?: boolean, role?: string, appKnowsKey?: boolean, unlinkResponse?: Response }

export interface FakeCall {
  body: Record<string, string | boolean | undefined>
  origin: string
  role: string
  /** The team that the call acts on: the `team` input of the call, else the default team of the key. */
  team: { id: string, name: string }
  options: FakeConsoleOptions
}

export type FakeHandlers = Record<string, (call: FakeCall) => Response>

export interface FakeGroup<State extends object = object> {
  handlers: FakeHandlers
  state: State
}

export const failure = (status: number, code: string, message: string) => Response.json({ code, message, ok: false, status }, { status })

export const ok = (value: unknown, status = 200) => Response.json({ ok: true, value }, { status })
