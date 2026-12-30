<script lang="ts">
  import { Button } from "../../button/svelte/index.ts";
  import { Toaster, toast } from "../../toast/svelte/index.ts";

  function show() {
    toast("Deployed", { description: "app.example.com is live.", action: { label: "Open", onAction: () => {} } });
  }
</script>

<div data-slot="example-toast" style="display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem">
  <Button label="Show a toast" onclick={show} />
  <Toaster />
</div>
