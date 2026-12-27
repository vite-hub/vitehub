<script lang="ts">
  import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "../../sheet/svelte/index.ts";
</script>

<div data-slot="example-sheet" style="display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem">
  <Sheet>
    <SheetTrigger>Open settings</SheetTrigger>
    <SheetContent>
      <SheetHeader>
        <SheetTitle>Settings</SheetTitle>
        <SheetDescription>Change the project settings.</SheetDescription>
      </SheetHeader>
      {#each Array.from({ length: 40 }, (_, index) => index + 1) as line (line)}<p data-slot="example-sheet-line">Setting {line}</p>{/each}
      <SheetFooter>
        <SheetClose>Done</SheetClose>
      </SheetFooter>
    </SheetContent>
  </Sheet>
</div>
