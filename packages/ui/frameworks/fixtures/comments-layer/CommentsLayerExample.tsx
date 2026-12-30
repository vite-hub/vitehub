import { useEffect, useState } from "react";
import { CommentLayer, CommentSelectionBar, useComments } from "../../.generated/react/components/vitehub/comments/index.ts";
import { observePage, options } from "./model.ts";

export function CommentsLayerExample() {
  const [config] = useState(options);
  const comments = useComments(config);
  const [selected, select] = useState(false);
  const [quote, setQuote] = useState("");
  useEffect(() => observePage(config.client, select, setQuote), [config]);
  return (
    <div data-slot="example-comments-layer" style={{ height: "180vh" }}>
      <p id="passage" style={{ margin: "0 auto", width: "60%", padding: "160px 0" }}>Check this price.</p>
      <output>{quote}</output>
      {selected && <CommentSelectionBar onComment={() => comments.enter()} />}
      <CommentLayer comments={comments} />
    </div>
  );
}
