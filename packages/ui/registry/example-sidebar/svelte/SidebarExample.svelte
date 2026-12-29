<script lang="ts">
  import Box from "@lucide/svelte/icons/box";
  import House from "@lucide/svelte/icons/house";
  import Rocket from "@lucide/svelte/icons/rocket";
  import Settings from "@lucide/svelte/icons/settings";
  import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarSeparator, SidebarTrigger } from "../../sidebar/svelte/index.ts";
</script>

<div data-slot="example-sidebar" style="contain: layout; height: 28rem; overflow: hidden; border: 1px solid var(--border); border-radius: calc(var(--vh-radius) * 1.5)">
  <SidebarProvider>
    <Sidebar>
      <SidebarHeader>
        <SidebarMenuButton size="lg"><Box aria-hidden="true" /><span>My app</span></SidebarMenuButton>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel label="Project" />
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton href="#overview" isActive><House aria-hidden="true" /><span>Overview</span></SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton href="#deploys"><Rocket aria-hidden="true" /><span>Deploys</span></SidebarMenuButton>
              <SidebarMenuBadge>12</SidebarMenuBadge>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarSeparator />
      <SidebarFooter>
        <SidebarMenuButton><Settings aria-hidden="true" /><span>Settings</span></SidebarMenuButton>
      </SidebarFooter>
    </Sidebar>
    <SidebarInset>
      <header data-slot="example-sidebar-header" style="display: flex; align-items: center; height: 3rem; padding-inline: 0.75rem">
        <SidebarTrigger />
      </header>
      <p style="padding: 1rem; margin: 0">Overview</p>
    </SidebarInset>
  </SidebarProvider>
</div>
