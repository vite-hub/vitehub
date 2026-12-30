import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import {
  sandboxRequirementError,
  collectSandboxRequirementOutput,
} from "../src/internal/requirements.ts";

describe("Sandbox requirement failures", () => {
  it("reports an effective timeout without retaining raw failure details", () => {
    const failure = Object.assign(new Error("token setup-secret failed"), {
      killed: true,
      signal: "SIGTERM",
      stderr: "token setup-secret failed",
    });
    const error = sandboxRequirementError(
      {
        args: [],
        command: "setup",
        name: "setup setup-secret",
      },
      failure,
      ["setup-secret"],
      10_000,
    );

    expect(error).toMatchObject({
      code: "SANDBOX_R0124",
      message: '[vitehub] Sandbox requirement "setup [redacted]" failed: timed out after 10000ms: token [redacted] failed',
    });
    expect(error.cause).toBeUndefined();
    expect(inspect(error, { depth: null })).not.toContain("setup-secret");
  });

  it("redacts whitespace-bearing secrets before trimming diagnostics", () => {
    const error = sandboxRequirementError(
      { args: [], command: "setup", name: "setup" },
      { stderr: "token setup-secret\n" },
      ["setup-secret\n"],
    );

    expect(error.message).toBe('[vitehub] Sandbox requirement "setup" failed: token [redacted]');
    expect(error.message).not.toContain("setup-secret");
  });

  it("suppresses diagnostic output when it cannot be exhaustively redacted", () => {
    const error = sandboxRequirementError(
      { args: [], command: "setup", name: "setup" },
      { exitCode: 1, stderr: "refreshed-state-secret" },
      [],
      undefined,
      false,
    );

    expect(error.message).toBe('[vitehub] Sandbox requirement "setup" failed: exit code 1');
    expect(error.message).not.toContain("refreshed-state-secret");
  });

  it("includes structured details alongside an exit status", () => {
    const error = sandboxRequirementError(
      { args: [], command: "setup", name: "setup" },
      { exitCode: 1, message: "provider rejected the credential" },
    );

    expect(error.message).toBe(
      '[vitehub] Sandbox requirement "setup" failed: exit code 1: provider rejected the credential',
    );
  });

  it("serializes structured diagnostic output", () => {
    const error = sandboxRequirementError(
      { args: [], command: "setup", name: "setup" },
      { exitCode: 1, stderr: { message: "provider rejected the credential" } },
    );

    expect(error.message).toContain('{"message":"provider rejected the credential"}');
    expect(error.message).not.toContain("[object Object]");
  });

  it.each(["stderr", "stdout"] as const)("redacts JSON-significant secrets from structured %s", (stream) => {
    const secret = "line\n\"quote\"\\path";
    const error = sandboxRequirementError(
      { args: [], command: "setup", name: "setup" },
      { exitCode: 1, [stream]: { detail: `credential ${secret} rejected` } },
      [secret],
    );

    expect(error.message).toBe(
      '[vitehub] Sandbox requirement "setup" failed: exit code 1: {"detail":"credential [redacted] rejected"}',
    );
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain(JSON.stringify(secret).slice(1, -1));
  });

  it.each(["stderr", "stdout"] as const)("redacts JSON-significant secret keys from structured %s", (stream) => {
    const secret = "line\n\"quote\"\\path";
    const error = sandboxRequirementError(
      { args: [], command: "setup", name: "setup" },
      { exitCode: 1, [stream]: { [secret]: "credential rejected" } },
      [secret],
    );

    expect(error.message).toBe(
      '[vitehub] Sandbox requirement "setup" failed: exit code 1: {"[redacted]":"credential rejected"}',
    );
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain(JSON.stringify(secret).slice(1, -1));
  });

  it("caps diagnostics at 4,000 characters including the ellipsis", () => {
    const error = sandboxRequirementError(
      { args: [], command: "setup", name: "setup" },
      { stderr: "x".repeat(4_001) },
    );
    const diagnostic = error.message.split("failed: ")[1]!;

    expect(diagnostic).toHaveLength(4_000);
    expect(diagnostic.endsWith("…")).toBe(true);
  });

  it("drains the stream after a split secret fills the diagnostic", async () => {
    const chunks = ["x".repeat(3_990) + "setup-", "secret!" + "y".repeat(32), "more", "output"];
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk === undefined) controller.close();
        else controller.enqueue(new TextEncoder().encode(chunk));
      },
    });

    const output = await collectSandboxRequirementOutput(stream, ["setup-secret"]);

    expect(output).toBe("x".repeat(3_990) + "[redacted…");
    expect(chunks).toHaveLength(0);
    expect(stream.locked).toBe(false);
  });

  it("propagates read failures after truncating the diagnostic", async () => {
    let first = true;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (first) controller.enqueue(new Uint8Array(8_192));
        else controller.error(new Error("disconnected"));
        first = false;
      },
    });

    await expect(collectSandboxRequirementOutput(stream, [])).rejects.toThrow("disconnected");
    expect(stream.locked).toBe(false);
  });

  it("bounds collected output while redacting secrets across chunks", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("credential setup-"));
        controller.enqueue(encoder.encode(`secret\n${"x".repeat(5_000)}`));
        controller.close();
      },
    });

    const output = await collectSandboxRequirementOutput(stream, ["setup-secret"]);

    expect(output).toHaveLength(4_000);
    expect(output.startsWith("credential [redacted]")).toBe(true);
    expect(output.endsWith("…")).toBe(true);
    expect(output).not.toContain("setup-secret");
  });
});
