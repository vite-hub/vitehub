<script lang="ts">
  import Star from "@lucide/svelte/icons/star";
  import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarTrigger } from "../../.generated/svelte/components/vitehub/sidebar/index.ts";

  let collapsed = $state(false);
  let asked = $state(0);
  const frame = "contain: layout; height: 12rem; overflow: hidden";
  const ask = () => {
    asked += 1;
  };
</script>

<div data-slot="example-sidebar-controlled">
  <button data-slot="example-parent" type="button" onclick={() => { collapsed = !collapsed; }}>{collapsed ? "Parent: collapsed" : "Parent: open"}</button>
  <div data-slot="example-bound" style={frame}>
    <SidebarProvider bind:collapsed>
      <Sidebar label="Bound">
        <SidebarContent>
          <SidebarMenuButton href="#bound"><span>Bound</span></SidebarMenuButton>
        </SidebarContent>
      </Sidebar>
      <SidebarInset><SidebarTrigger label="Toggle bound" /></SidebarInset>
    </SidebarProvider>
  </div>
  <div data-slot="example-refused" style={frame}>
    <SidebarProvider bind:collapsed={() => false, ask} bind:openMobile={() => false, ask}>
      <Sidebar label="Refused">
        <SidebarContent>
          <SidebarMenuButton disabled href="#refused"><span>Refused</span></SidebarMenuButton>
        </SidebarContent>
      </Sidebar>
      <SidebarInset>
        <SidebarTrigger label="Toggle refused" />
        <p data-slot="example-asked">Asked {asked}</p>
      </SidebarInset>
    </SidebarProvider>
  </div>
  <div data-slot="example-free" style={frame}>
    <SidebarProvider defaultCollapsed>
      {#snippet children({ isMobile })}
        <Sidebar collapsible="offcanvas" label="Free" side="right">
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Group</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton size="sm">
                      {#snippet render({ props })}<a {...props} href="#free"><span>Free</span></a>{/snippet}
                    </SidebarMenuButton>
                    <SidebarMenuSub>
                      <SidebarMenuSubItem>
                        <SidebarMenuSubButton href="#sub" isActive><span>Sub</span></SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                      <SidebarMenuSubItem>
                        <SidebarMenuSubButton><span>Sub button</span></SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    </SidebarMenuSub>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter stacked>
            <span>Footer</span>
            {#snippet actions()}<button type="button">Action</button>{/snippet}
            {#snippet trailing()}<span>Trailing</span>{/snippet}
          </SidebarFooter>
        </Sidebar>
        <SidebarInset>
          <SidebarTrigger label="Toggle free">{#snippet icon()}<Star aria-hidden="true" />{/snippet}</SidebarTrigger>
          <p data-slot="example-mobile">{isMobile ? "Mobile" : "Desktop"}</p>
        </SidebarInset>
      {/snippet}
    </SidebarProvider>
  </div>
</div>
