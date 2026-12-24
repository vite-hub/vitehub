import type { CommentThread } from "@vite-hub/comments/client";
import { computed, type Ref } from "vue";
import { selectComment, type CommentSelection } from "./comments-core.ts";

export { commentThreadKey } from "./comments-core.ts";

export function useSelectedComment(threads: Ref<readonly CommentThread[]>, id: Ref<string | null>) {
  const selection = computed<CommentSelection>(previous => selectComment(threads.value, id.value, previous));
  return computed(() => selection.value.thread);
}
