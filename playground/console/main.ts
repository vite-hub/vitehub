const mcpPath = `${import.meta.env.BASE_URL}mcp-client`
const pathname = window.location.pathname.replace(/\/+$/, "")
if (pathname === mcpPath || pathname === `${mcpPath}/callback`) {
  const mode = document.createElement("meta")
  mode.name = "vitehub-console-mode"
  mode.content = "account"
  document.head.append(mode)
  const boot = document.createElement("div")
  boot.dataset.vitehubBoot = "shell"
  boot.hidden = true
  document.body.append(boot)
}

void import("../../packages/vite-hub/src/console/runtime/client/main.js")
