import { loadViteHubPageTools } from "@vite-hub/internal/runtime/page-tools-loader"

void loadViteHubPageTools({ session: new URL("../tools", import.meta.url).pathname })
