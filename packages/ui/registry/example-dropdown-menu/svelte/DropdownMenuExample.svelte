<script lang="ts">
  import ScrollText from "@lucide/svelte/icons/scroll-text";
  import Settings from "@lucide/svelte/icons/settings";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../dropdown-menu/svelte/index.ts";

  let preview = $state(true);
  let region = $state("auto");
</script>

<div data-slot="example-dropdown-menu" style="display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem">
  <DropdownMenu>
    <DropdownMenuTrigger>Project</DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuGroup label="Project">
        <DropdownMenuItem value="settings"><Settings aria-hidden="true" />Settings<DropdownMenuShortcut>⌘,</DropdownMenuShortcut></DropdownMenuItem>
        <DropdownMenuItem value="logs"><ScrollText aria-hidden="true" />Logs</DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem bind:checked={preview} value="preview">Preview deploys</DropdownMenuCheckboxItem>
      <DropdownMenuRadioGroup bind:value={region}>
        <DropdownMenuRadioItem value="auto">Any region</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="eu">Europe</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>Share</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem value="link">Copy link</DropdownMenuItem>
          <DropdownMenuItem value="email">Email</DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSeparator />
      <DropdownMenuItem value="delete" destructive><Trash2 aria-hidden="true" />Delete</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</div>
