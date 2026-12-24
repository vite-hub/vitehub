import { Rocket, ScrollText } from "lucide-react";
import { useState } from "react";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "../../command/react/index.ts";
import { DialogTrigger } from "../../dialog/react/index.ts";

export function CommandExample() {
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState("");
  return (
    <div data-slot="example-command" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Command onAction={(event) => setLast(event.value)}>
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
      <CommandDialog open={open} onOpenChange={setOpen} onAction={(event) => setLast(event.value)} trigger={<DialogTrigger>Open palette</DialogTrigger>}>
        <CommandInput />
        <CommandList>
          <CommandEmpty />
          <CommandItem value="deploy">Deploy</CommandItem>
          <CommandItem value="rollback">Roll back</CommandItem>
        </CommandList>
      </CommandDialog>
      <output data-slot="example-command-last">{last}</output>
    </div>
  );
}
