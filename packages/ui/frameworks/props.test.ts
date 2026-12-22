import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { generate } from "./generate.ts";

generate();
const { useModel } = await import("./.generated/react/components/vitehub/core/props.ts");

test("useModel shows a controlled null, not the last local value", () => {
  const changes: (string | null)[] = [];
  function Probe({ value }: { value: string | null | undefined }) {
    const [model, setModel] = useModel<string | null>(value, "initial", (next) => changes.push(next));
    if (!changes.length) setModel("a");
    return String(model);
  }
  assert.equal(renderToString(createElement(Probe, { value: undefined })), "a");
  assert.deepEqual(changes, ["a"]);
  changes.length = 0;
  assert.equal(renderToString(createElement(Probe, { value: null })), "null");
});
