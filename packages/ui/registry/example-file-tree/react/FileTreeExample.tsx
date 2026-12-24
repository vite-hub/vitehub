"use client";

import { useState } from "react";
import { FileTree } from "../../file-tree/react/index.ts";

const paths = ["app/app.vue", "app/components/Greeting.vue", "server/api/chat.post.ts", "package.json", "README.md"];
const options = { search: true };

export function FileTreeExample() {
  const [selected, setSelected] = useState<string | undefined>("app/components/Greeting.vue");
  return (
    <div data-slot="example-file-tree" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "20rem" }}>
      <FileTree selectedPath={selected} onSelectedPathChange={setSelected} paths={paths} options={options} />
      <p data-slot="example-file-tree-selection">{selected ?? "No file selected"}</p>
    </div>
  );
}
