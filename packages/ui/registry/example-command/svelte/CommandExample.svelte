<script lang="ts">
  import Rocket from "@lucide/svelte/icons/rocket";
  import ScrollText from "@lucide/svelte/icons/scroll-text";
  import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "../../command/svelte/index.ts";
  import { DialogTrigger } from "../../dialog/svelte/index.ts";

  let open = $state(false);
  let last = $state("");
</script>

<div data-slot="example-command" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 24rem">
  <Command onAction={(event) => { last = event.value; }}>
    <CommandInput />
    <CommandList>
      <CommandEmpty />
      <CommandGroup heading="Project">
        <CommandItem value="deploy"><Rocket aria-hidden="true" />Deploy</CommandItem>
        <CommandItem value="logs" shortcut="mod+l"><ScrollText aria-hidden="true" />Open logs<CommandShortcut /></CommandItem>
      </CommandGroup>
      <CommandSeparator />
      <CommandGroup heading="Account">
        <CommandItem value="sign-out">Sign out</CommandItem>
      </CommandGroup>
    </CommandList>
  </Command>
  <CommandDialog bind:open onAction={(event) => { last = event.value; }}>
    {#snippet trigger()}<DialogTrigger>Open palette</DialogTrigger>{/snippet}
    <CommandInput />
    <CommandList>
      <CommandEmpty />
      <CommandItem value="deploy">Deploy</CommandItem>
      <CommandItem value="rollback">Roll back</CommandItem>
    </CommandList>
  </CommandDialog>
  <output data-slot="example-command-last">{last}</output>
</div>
