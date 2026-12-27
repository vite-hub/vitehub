import { ScrollText, Settings, Trash2 } from "lucide-react";
import { useState } from "react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../dropdown-menu/react/index.ts";

export function DropdownMenuExample() {
  const [preview, setPreview] = useState(true);
  const [region, setRegion] = useState("auto");
  return (
    <div data-slot="example-dropdown-menu" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <DropdownMenu>
        <DropdownMenuTrigger>Project</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuGroup label="Project">
            <DropdownMenuItem value="settings"><Settings aria-hidden="true" />Settings<DropdownMenuShortcut>⌘,</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuItem value="logs"><ScrollText aria-hidden="true" />Logs</DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked={preview} onCheckedChange={setPreview} value="preview">Preview deploys</DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value={region} onValueChange={setRegion}>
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
  );
}
