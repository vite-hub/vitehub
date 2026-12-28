import { expect, it } from "vitest";
import { carryWorkerResolutions } from "../src/babysitter/repair-evidence.ts";

it("carries only the first matching worker resolution across a push", () => {
  const claimed = [{ id: "1", path: "old" }, { id: "2" }, { id: "3" }, { id: "4" }];
  const resolution = { isResolved: true, resolutionSource: "worker", resolutionObservedAt: "first" };
  const current = [
    { id: "3", ...resolution, isResolved: false },
    { id: "2", ...resolution, resolutionSource: "forge" },
    { id: "other", node_id: "1", ...resolution, path: "new" },
    { id: "1", ...resolution, resolutionObservedAt: "second" },
    { id: "2", ...resolution },
  ];
  expect(carryWorkerResolutions(claimed, current)).toEqual([
    { id: "1", path: "old", ...resolution }, { id: "2" }, { id: "3" }, { id: "4" },
  ]);
  expect(carryWorkerResolutions(claimed, undefined)).toEqual(claimed);
  expect(claimed[0]).toEqual({ id: "1", path: "old" });
});
