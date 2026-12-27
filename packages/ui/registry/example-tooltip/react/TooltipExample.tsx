import { Settings } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../tooltip/react/index.ts";

export function TooltipExample() {
  return (
    <div data-slot="example-tooltip" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Tooltip label="Deploy the main branch">
        <TooltipTrigger>Deploy</TooltipTrigger>
      </Tooltip>
      <Tooltip delay={0}>
        <TooltipTrigger aria-label="Settings"><Settings aria-hidden="true" /></TooltipTrigger>
        <TooltipContent side="bottom">Settings</TooltipContent>
      </Tooltip>
    </div>
  );
}
