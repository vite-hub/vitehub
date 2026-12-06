export type ConsoleUiAction = { operation: string } | { uiOnly: string } | "pending"

export type ConsoleUiActions = Record<string, ConsoleUiAction>
