export interface FakeApp { id: string, teamId: string, url: string, label: string | null, createdBy: string, createdAt: number, publicKey: string | null, keyVariable: string | null }

export interface FakeConsoleOptions { accountWide?: boolean, role?: string, appKnowsKey?: boolean, archiveResponse?: Response }

export interface FakeCall {
  body: Record<string, string | boolean | undefined>
  origin: string
  role: string
  team: { id: string, name: string }
  options: FakeConsoleOptions
}

export type FakeHandlers = Record<string, (call: FakeCall) => Response>

export interface FakeGroup<State extends object = object> {
  handlers: FakeHandlers
  state: State
}

export const failure = (status: number, code: string, message: string) => Response.json({ ok: false, failure: { code, why: message, status } }, { status })

export const ok = (output: unknown, status = 200) => Response.json({ ok: true, output }, { status })
