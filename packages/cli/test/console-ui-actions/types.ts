export type ConsoleUiAction = { operation: string } | { uiOnly: string }

export type ConsoleUiActions = Record<string, ConsoleUiAction>
