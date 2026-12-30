import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "../../sheet/react/index.ts";

export function SheetExample() {
  return (
    <div data-slot="example-sheet" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Sheet>
        <SheetTrigger>Open settings</SheetTrigger>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Settings</SheetTitle>
            <SheetDescription>Change the project settings.</SheetDescription>
          </SheetHeader>
          {Array.from({ length: 40 }, (_, index) => <p key={index} data-slot="example-sheet-line">{`Setting ${index + 1}`}</p>)}
          <SheetFooter>
            <SheetClose>Done</SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
