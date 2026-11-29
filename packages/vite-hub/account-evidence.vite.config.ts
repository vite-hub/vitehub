import { mergeConfig } from "vite"

import base from "./console.account.vite.config"

export default mergeConfig(base, {
  server: { host: "127.0.0.1", port: 4952, strictPort: true },
  plugins: [{
    name: "account-evidence",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? "/"
        if (!url.startsWith("/src/") && !url.startsWith("/@") && !url.startsWith("/node_modules/") && !url.startsWith("/api/") && !/\.[a-z0-9]+(\?|$)/i.test(url.split("?")[0])) req.url = "/src/console/hosted/account.html"
        next()
      })
    },
    transformIndexHtml: (html: string) => html.replace("../runtime/client/main.js", "/src/console/runtime/client/main.js"),
  }],
})
