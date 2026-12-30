import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../tabs/react/index.ts";

export function TabsExample() {
  return (
    <div data-slot="example-tabs" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="deploys">Deploys</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">The project runs on Cloudflare.</TabsContent>
        <TabsContent value="deploys">12 deploys this week.</TabsContent>
        <TabsContent value="settings">Change the name and the region.</TabsContent>
      </Tabs>
    </div>
  );
}
