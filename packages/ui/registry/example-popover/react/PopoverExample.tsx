import { useState } from "react";
import { Button } from "../../button/react/index.ts";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "../../popover/react/index.ts";

export function PopoverExample() {
  const [open, setOpen] = useState(false);
  return (
    <div data-slot="example-popover" style={{ display: "flex", gap: "0.75rem" }}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="outline" />}>Share</PopoverTrigger>
        <PopoverContent>
          <p style={{ margin: "0 0 0.5rem" }}>Anyone with the link can view this deployment.</p>
          <PopoverClose render={<Button size="sm" />}>Done</PopoverClose>
        </PopoverContent>
      </Popover>
    </div>
  );
}
