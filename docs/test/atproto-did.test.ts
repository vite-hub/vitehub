import { H3 } from "h3";
import { describe, expect, it } from "vitest";
import atprotoDid from "../server/routes/.well-known/atproto-did";

describe("/.well-known/atproto-did", () => {
  it("serves the Executor publisher DID as plain text", async () => {
    const response = await new H3().get("/.well-known/atproto-did", atprotoDid).request("https://vitehub.dev/.well-known/atproto-did");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
    expect((await response.text()).trim()).toBe("did:web:api.executor.sh:publishers:nl3cfykoqkqcvml52tig5a5h");
  });
});
