<script lang="ts">
  import { FilterSearch } from "../../filter-search/svelte/index.ts";
  import type { ChoicesInputModel, ChoicesInputState } from "../../filter-search/svelte/index.ts";

  const suppliers = ["Acme", "Nordic Parts", "Vakuum AG"];
  let text = $state("");
  let status: ChoicesInputState = $state("idle");
  let error: Error | undefined = $state();
  let shown = $state(suppliers);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const choices: ChoicesInputModel = {
    get text() {
      return text;
    },
    get status() {
      return status;
    },
    get error() {
      return error;
    },
    setText: (next) => (text = next),
    abort: () => {
      clearTimeout(timer);
      status = "idle";
    },
    clear: () => {
      clearTimeout(timer);
      text = "";
      error = undefined;
      status = "idle";
      shown = suppliers;
    },
    submit: () => {
      status = "thinking";
      timer = setTimeout(() => {
        if (/error/i.test(text)) {
          error = new Error("The gateway timed out. Try again.");
          status = "error";
          return;
        }
        const [, rest = ""] = text.split(/except/i);
        shown = suppliers.filter((name) => !rest.toLowerCase().includes(name.slice(0, 3).toLowerCase()));
        status = "ready";
      }, 800);
    },
  };
</script>

<div data-slot="example-filter-search" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 28rem">
  <FilterSearch {choices} label="Filter suppliers" placeholder="Try: suppliers except vak" />
  <output data-slot="example-filter-search-shown" style="font-size: 0.875rem">{shown.join(", ")}</output>
</div>
