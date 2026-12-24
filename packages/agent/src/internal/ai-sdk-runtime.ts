export async function loadAiSdk() {
  return await import("./ai-sdk-bindings.ts")
}
