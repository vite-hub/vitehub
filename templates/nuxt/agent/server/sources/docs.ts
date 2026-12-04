import { glob } from "vite-hub/source"

export default glob({ cwd: "docs", include: "**/*.md" })
