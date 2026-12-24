<script lang="ts">
  import { PatchDiff } from "../../code-view/svelte/index.ts";

  const patch = `diff --git a/app/components/Greeting.vue b/app/components/Greeting.vue
--- a/app/components/Greeting.vue
+++ b/app/components/Greeting.vue
@@ -1,3 +1,3 @@
 <template>
-  <p>Hello, {{ name }}</p>
+  <p class="text-sm">Hello, {{ name }}!</p>
 </template>
`;
</script>

<div data-slot="example-code-view" style="min-width: 0; max-width: 40rem">
  <PatchDiff {patch} options={{ diffStyle: "unified" }} />
</div>
