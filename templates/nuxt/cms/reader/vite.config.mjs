const cms = process.env.CMS_URL || "http://localhost:3000"

export default {
  define: { __CMS_URL__: JSON.stringify(cms) },
  server: { proxy: { "^/api/content/list$": { target: cms, changeOrigin: true } } },
}
