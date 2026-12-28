import { describe, expect, it } from "vitest";
import { babysitterPassResultSchema } from "../src/babysitter.ts";
import {
  createBabysitterPassResultSchema,
  type BabysitterResultDiagnostic,
} from "../src/babysitter/result.ts";

describe("Babysitter provider result", () => {
  it("keeps a valid automated review class and drops any other value", () => {
    const { validate } = babysitterPassResultSchema["~standard"];
    expect(validate({ disposition: "park", text: "Assessed", automatedReview: "P2" })).toEqual({ value: { disposition: "park", text: "Assessed", automatedReview: "P2" } });
    expect(validate({ disposition: "park", text: "Assessed", automatedReview: "none" })).toEqual({ value: { disposition: "park", text: "Assessed", automatedReview: "none" } });
    expect(validate({ disposition: "park", text: "Assessed", automatedReview: "high" })).toEqual({ value: { disposition: "park", text: "Assessed" } });
  });

  it("keeps a valid code review report and reports a malformed one", () => {
    const diagnostics: BabysitterResultDiagnostic[] = [];
    const { validate } = createBabysitterPassResultSchema(value => diagnostics.push(value))["~standard"];
    const codeReview = { head: "b".repeat(40), rounds: 2, verdict: "blocking", findings: { P0: 0, P1: 1, P2: 3 } };
    expect(validate({ disposition: "park", text: "Reviewed", codeReview })).toEqual({ value: { disposition: "park", text: "Reviewed", codeReview } });
    expect(diagnostics).toEqual([]);
    for (const invalid of [{ ...codeReview, head: "HEAD" }, { ...codeReview, rounds: 0 }, { ...codeReview, verdict: "approved" }, { ...codeReview, findings: { P0: 0, P1: -1, P2: 0 } }]) {
      expect(validate({ disposition: "park", text: "Reviewed", codeReview: invalid })).toEqual({ value: { disposition: "park", text: "Reviewed" } });
    }
    expect(diagnostics).toEqual(Array.from({ length: 4 }, () => ({ code: "invalid-code-review", field: "codeReview" })));
  });

  it("accepts an explicit human action only without a dependency and rejects a conflicting assessment", () => {
    const { validate } = babysitterPassResultSchema["~standard"];
    const result = { disposition: "park", text: "Waiting" };
    const external = { kind: "external", reason: "Verify the screenshots" };
    const manual = { ...external, requiresHuman: true };
    const wake = { kind: "checks", repository: "acme/app", headSha: "a".repeat(40) };
    expect(validate({ ...result, wait: manual, reviewedHead: wake.headSha })).toEqual({ value: { ...result, wait: manual } });
    for (const requiresHuman of ["true", 1, false, null]) {
      expect(validate({ ...result, wait: { ...external, requiresHuman } })).toEqual({ value: { ...result, wait: external } });
    }
    expect(validate({ ...result, wait: { ...manual, wake } })).toEqual({ value: { ...result, wait: { ...external, wake } } });
    expect(validate({ ...result, wait: { ...manual, wake: {} } })).toEqual({ value: { ...result, wait: external } });
  });

  it("reports malformed supplied coordination fields without rejecting useful output", () => {
    const diagnostics: BabysitterResultDiagnostic[] = [];
    const schema = createBabysitterPassResultSchema((value) => diagnostics.push(value));
    expect(
      schema["~standard"].validate({
        disposition: "park",
        text: "Repair pushed",
        wait: { kind: "checks" },
        reviewedHead: "unknown",
      }),
    ).toEqual({ value: { disposition: "park", text: "Repair pushed" } });
    expect(diagnostics).toEqual([
      { code: "invalid-wait", field: "wait" },
      { code: "invalid-reviewed-head", field: "reviewedHead" },
    ]);
  });

  it("does not warn for omitted hints and reports invalid external dependency identities", () => {
    const diagnostics: BabysitterResultDiagnostic[] = [];
    const schema = createBabysitterPassResultSchema((value) => diagnostics.push(value));
    schema["~standard"].validate({ disposition: "retry" });
    expect(diagnostics).toEqual([]);
    expect(
      schema["~standard"].validate({
        disposition: "park",
        wait: {
          kind: "external",
          reason: "Permission needs an operator action",
          wake: { kind: "checks", repository: "invalid", headSha: "a".repeat(40) },
        },
      }),
    ).toEqual({
      value: {
        disposition: "park",
        text: "Babysitter pass completed.",
        wait: { kind: "external", reason: "Permission needs an operator action" },
      },
    });
    expect(diagnostics).toEqual([{ code: "invalid-wake", field: "wait.wake" }]);
  });
  it("keeps a park result when an older model omits or invents wait metadata", () => {
    const validate = (value: unknown) => babysitterPassResultSchema["~standard"].validate(value);
    expect(validate({ disposition: "park", text: "waiting", wait: { reason: "checks" } })).toEqual({
      value: { disposition: "park", text: "waiting" },
    });
    expect(
      validate({ disposition: "park", text: "waiting", wait: { kind: "evidence-changed" } }),
    ).toEqual({
      value: { disposition: "park", text: "waiting" },
    });
  });

  it("supplies a bounded text fallback when the provider omitted optional prose", () => {
    expect(babysitterPassResultSchema["~standard"].validate({ disposition: "retry" })).toEqual({
      value: { disposition: "retry", text: "Babysitter pass completed." },
    });
  });
});
