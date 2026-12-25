import { Button } from "../../button/react/index.ts";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "../../card/react/index.ts";

export function CardExample() {
  return (
    <div data-slot="example-card" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Card>
        <CardHeader>
          <CardTitle>Production</CardTitle>
          <CardDescription>Deployed 3 minutes ago from main.</CardDescription>
          <CardAction><Button size="xs" variant="ghost" label="Logs" /></CardAction>
        </CardHeader>
        <CardContent>app.example.com</CardContent>
        <CardFooter><Button size="sm" label="Redeploy" /></CardFooter>
      </Card>
    </div>
  );
}
