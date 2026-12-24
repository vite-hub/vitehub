import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "../../dialog/react/index.ts";
import { Input } from "../../input/react/index.ts";

export function DialogExample() {
  return (
    <div data-slot="example-dialog" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Dialog>
        <DialogTrigger>Rename project</DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename project</DialogTitle>
            <DialogDescription>The URL of the project changes too.</DialogDescription>
          </DialogHeader>
          <Input aria-label="Project name" defaultValue="my-app" />
          <DialogFooter>
            <DialogClose>Cancel</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
