const { generateText, jsonSchema, LoadAPIKeyError, Output } = await import("ai").catch((error: unknown) => { throw error })

export { generateText, jsonSchema, LoadAPIKeyError, Output }
