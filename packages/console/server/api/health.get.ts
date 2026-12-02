export default {
  fetch(): Response {
    return Response.json({ ok: true, commit: globalThis.process?.env?.VITEHUB_BUILD_COMMIT || null }, { headers: { "cache-control": "no-store" } })
  },
}
