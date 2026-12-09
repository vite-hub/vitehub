import { defineConfig } from "vite-plus"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    server: { deps: { inline: [/packages\/runtime\/dist/] } },
  },
})
