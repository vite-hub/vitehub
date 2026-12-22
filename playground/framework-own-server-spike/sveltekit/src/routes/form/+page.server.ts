export const actions = {
  default: async ({ request, cookies }) => {
    const data = await request.formData()
    cookies.set("form_seen", "1", { path: "/" })
    return { greeting: `hello ${data.get("name")}` }
  },
}
