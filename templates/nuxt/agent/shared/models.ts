export const models = [
  { id: "openai/gpt-5.1-mini", label: "GPT-5.1 mini" },
  { id: "anthropic/claude-sonnet-4.5", label: "Claude Sonnet 4.5" },
  { id: "google/gemini-3-flash", label: "Gemini 3 Flash" },
] as const

export type ModelId = typeof models[number]["id"]

export const isModelId = (value: unknown): value is ModelId => models.some(model => model.id === value)

export const defaultModel: ModelId = "openai/gpt-5.1-mini"
