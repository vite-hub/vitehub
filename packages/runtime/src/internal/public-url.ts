// Generated Agent registries set the Agent names that `resolvePublicUrl()` reads, the page tools read the configured
// origins, and the build checks `publicUrl` as the server checks `VITEHUB_PUBLIC_URL`. Applications do not call these.
export { configuredAppOrigin, configuredPublicOrigins, parsePublicOrigin, registerPublicUrlAgentName, resetPublicUrlAgentNames } from "../public-url.ts"
