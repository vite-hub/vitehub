import { Button } from "../../button/react/index.ts";
import { Toaster, toast } from "../../toast/react/index.ts";

function show() {
  toast("Deployed", { description: "app.example.com is live.", action: { label: "Open", onAction: () => {} } });
}

export function ToastExample() {
  return (
    <div data-slot="example-toast" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
      <Button label="Show a toast" onClick={show} />
      <Toaster />
    </div>
  );
}
