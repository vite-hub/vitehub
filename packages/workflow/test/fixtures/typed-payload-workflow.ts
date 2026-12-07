import { defineWorkflow } from "../../src/definition.ts"

export default defineWorkflow<{ email: string }>({ run: async ({ payload }) => ({ userId: `user:${payload.email}` }) })
