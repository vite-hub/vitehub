import { defineEventHandler, setResponseHeader } from "h3";

const viteHubExecutorPublisherDidForVitehubDevPackages = "did:web:api.executor.sh:publishers:nl3cfykoqkqcvml52tig5a5h";

export default defineEventHandler((event) => {
  setResponseHeader(event, "content-type", "text/plain; charset=utf-8");
  return viteHubExecutorPublisherDidForVitehubDevPackages;
});
