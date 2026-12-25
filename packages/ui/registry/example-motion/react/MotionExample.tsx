"use client";

import { Bookmark, Check } from "lucide-react";
import { useState } from "react";
import { MorphText, MotionList, RollNumber, SwapIcon } from "../../motion/react/index.ts";

export function MotionExample() {
  const [saved, setSaved] = useState(false);
  const files = saved ? ["index.ts", "app.vue", "saved.md"] : ["index.ts", "app.vue"];
  return (
    <div data-slot="example-motion" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "0.5rem" }}>
      <button data-slot="example-motion-toggle" type="button" style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem" }} onClick={() => setSaved(!saved)}>
        <SwapIcon name={saved ? "check" : "bookmark"} enter={saved ? "draw" : undefined}>
          {({ name }) => (name === "check" ? <Check size={16} /> : <Bookmark size={16} />)}
        </SwapIcon>
        Save
      </button>
      <MorphText text={saved ? "Saved to your list" : "Not saved"} />
      <RollNumber value={saved ? 42 : 41} />
      <MotionList render={({ props, children }) => <ul {...props} style={{ margin: 0, paddingLeft: "1rem" }}>{children}</ul>}>
        {files.map((file) => <li key={file}>{file}</li>)}
      </MotionList>
    </div>
  );
}
