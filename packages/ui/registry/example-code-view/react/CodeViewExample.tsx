import { PatchDiff } from "../../code-view/react/index.ts";

const patch = `diff --git a/app/components/Greeting.vue b/app/components/Greeting.vue
--- a/app/components/Greeting.vue
+++ b/app/components/Greeting.vue
@@ -1,3 +1,3 @@
 <template>
-  <p>Hello, {{ name }}</p>
+  <p class="text-sm">Hello, {{ name }}!</p>
 </template>
`;

export function CodeViewExample() {
  return (
    <div data-slot="example-code-view" style={{ minWidth: 0, maxWidth: "40rem" }}>
      <PatchDiff patch={patch} options={{ diffStyle: "unified" }} />
    </div>
  );
}
