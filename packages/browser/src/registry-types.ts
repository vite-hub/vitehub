declare global {
  interface ViteHubBrowserDefinitionModules {}
}

export type BrowserDefinitionName = keyof ViteHubBrowserDefinitionModules

export type BrowserRegistryDefinition<TName extends keyof ViteHubBrowserDefinitionModules>
  = ViteHubBrowserDefinitionModules[TName] extends { default?: infer TDefinition } ? NonNullable<TDefinition> : never

type BrowserDefinitionInput<TDefinition>
  = TDefinition extends { handler: (input: infer TInput, ...args: any[]) => any } ? TInput : unknown

export type BrowserDefinitionInputArgs<TDefinition>
  = unknown extends BrowserDefinitionInput<TDefinition>
    ? [input?: BrowserDefinitionInput<TDefinition>]
    : undefined extends BrowserDefinitionInput<TDefinition>
      ? [input?: BrowserDefinitionInput<TDefinition>]
      : [input: BrowserDefinitionInput<TDefinition>]

/** The value that the handler of a Browser Definition returns, after `await`. */
export type BrowserDefinitionOutput<TDefinition>
  = TDefinition extends { handler: (...args: never[]) => infer TResult } ? Awaited<TResult> : unknown
