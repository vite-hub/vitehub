<script setup lang="ts">
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@ui-sdk/vue/dialog";
import { Icon } from "@vite-hub/ui";
type LineKind = "added" | "removed" | undefined;

const files = [
  {
    path: "app/middleware/login.ts",
    added: false,
    additions: 2,
    deletions: 2,
    diff: `@@ -4,6 +4,6 @@
 export default defineNuxtRouteMiddleware((to) => {
   const next = to.query.next;
-  const redirectTo =
-    typeof next === "string" && next.startsWith("/") ? next : "/";
+  const redirectTo = safeRedirect(next);
+
   return navigateTo(redirectTo);
 });`,
  },
  {
    path: "app/utils/safe-redirect.ts",
    added: true,
    additions: 7,
    deletions: 0,
    diff: `@@ -0,0 +1,7 @@
+export function safeRedirect(next: unknown) {
+  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//")) {
+    return "/";
+  }
+
+  return next;
+}`,
  },
];

function lines(diff: string) {
  return diff.split("\n").map((line) => {
    if (line.startsWith("@@")) return { header: true, text: line, kind: undefined as LineKind };
    const kind: LineKind = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : undefined;
    return { header: false, text: line.slice(1), kind };
  });
}
</script>

<template>
  <Trace class="w-full max-w-sm">
    <TraceCollapsible default-open>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon><Icon name="i-lucide-git-commit-horizontal" /></TraceIcon>
          <TraceTitle>Committed a1b2c3d: Fix the login redirect</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>
          <Dialog
            v-for="file in files"
            :key="file.path">
            <DialogTrigger>
              <TraceLine>
                <TraceIcon><Icon :name="file.added ? 'i-lucide-file-plus' : 'i-lucide-square-pen'" /></TraceIcon>
                <TraceTitle>{{ file.added ? "Added" : "Edited" }} {{ file.path }}</TraceTitle>
                <TraceDescription class="font-mono">
                  +{{ file.additions }} −{{ file.deletions }}
                </TraceDescription>
                <TraceIcon><Icon name="i-lucide-chevron-right" /></TraceIcon>
              </TraceLine>
            </DialogTrigger>
            <DialogBackdrop />
      <DialogContent class="vh-docs-sheet p-5">
        <DialogTitle>{{ file.path }}</DialogTitle>
        <DialogDescription>{{ `${file.additions} additions, ${file.deletions} deletions` }}</DialogDescription>
        <DialogClose aria-label="Close"><Icon name="i-lucide-x" /></DialogClose>
              <CodeBlock>
                <CodeBlockContent>
                  <CodeBlockLine
                    v-for="(line, index) in lines(file.diff)"
                    :key="index"
                    :kind="line.kind"
                    :class="line.header ? 'text-muted' : undefined"
                  >
                    {{ line.text }}
                  </CodeBlockLine>
                </CodeBlockContent>
              </CodeBlock>
            </DialogContent>
    </Dialog>
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>
</template>
