import { commentIconPath } from "@vite-hub/ui/comments/core";
import { h, type FunctionalComponent } from "vue";

export { commentIconPath };

export const CommentIcon: FunctionalComponent<{ active?: boolean; leading?: boolean }> = ({ active, leading }) =>
  h("svg", { "aria-hidden": "true", "data-slot": leading ? "leadingIcon" : "comment-icon", width: "1em", height: "1em", viewBox: "0 0 24 24", fill: "currentColor" }, h("path", { d: commentIconPath(active) }));
