import { useState } from "react";
import { ToolList } from "../../tool-list/react/index.ts";
import type { ToolListTool } from "../../tool-list/react/index.ts";

const tools: ToolListTool[] = [
  {
    name: "read_file",
    description: "Read a file from the workspace.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "The file path." } }, required: ["path"] },
    outputSchema: { type: "string" },
  },
  { name: "run_tests", description: "Run the tests of one package.", inputSchema: { type: "object", properties: { filter: { type: "string" } } } },
];

export function ToolListExample() {
  const [selected, setSelected] = useState("");
  return (
    <div data-slot="example-tool-list" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "32rem" }}>
      <ToolList tools={tools} calls={{ read_file: 3, run_tests: 1 }} onSelect={({ tool }) => setSelected(tool.name)} />
      <p data-slot="example-tool-list-selected" role="status">{selected ? `Selected: ${selected}` : "No tool selected."}</p>
    </div>
  );
}
