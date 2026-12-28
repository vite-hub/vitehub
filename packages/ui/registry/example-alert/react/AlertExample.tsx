import { Alert, AlertActions, AlertClose, AlertContent, AlertDescription, AlertTitle } from "../../alert/react/index.ts";
import { Button } from "../../button/react/index.ts";

export function AlertExample() {
  return (
    <div data-slot="example-alert" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Alert tone="info">
        <AlertContent>
          <AlertTitle>A new version is out</AlertTitle>
          <AlertDescription>ViteHub 0.7 adds the registry.</AlertDescription>
        </AlertContent>
      </Alert>
      <Alert tone="error" variant="outline">
        <AlertContent>
          <AlertTitle>The deploy failed</AlertTitle>
          <AlertDescription>The build step exited with code 1.</AlertDescription>
          <AlertActions><Button size="xs" label="Open logs" /></AlertActions>
        </AlertContent>
        <AlertClose />
      </Alert>
    </div>
  );
}
