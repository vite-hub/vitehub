import { Star } from "lucide-react";
import { useState } from "react";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarTrigger } from "../../.generated/react/components/vitehub/sidebar/index.ts";

const frame = { contain: "layout", height: "12rem", overflow: "hidden" };

export function SidebarControlledExample() {
  const [collapsed, setCollapsed] = useState(false);
  const [asked, setAsked] = useState(0);
  const ask = () => setAsked((count) => count + 1);
  return (
    <div data-slot="example-sidebar-controlled">
      <button data-slot="example-parent" type="button" onClick={() => setCollapsed(!collapsed)}>{collapsed ? "Parent: collapsed" : "Parent: open"}</button>
      <div data-slot="example-bound" style={frame}>
        <SidebarProvider collapsed={collapsed} onCollapsedChange={setCollapsed}>
          <Sidebar label="Bound">
            <SidebarContent>
              <SidebarMenuButton href="#bound"><span>Bound</span></SidebarMenuButton>
            </SidebarContent>
          </Sidebar>
          <SidebarInset><SidebarTrigger label="Toggle bound" /></SidebarInset>
        </SidebarProvider>
      </div>
      <div data-slot="example-refused" style={frame}>
        <SidebarProvider collapsed={false} openMobile={false} onCollapsedChange={ask} onOpenMobileChange={ask}>
          <Sidebar label="Refused">
            <SidebarContent>
              <SidebarMenuButton disabled href="#refused"><span>Refused</span></SidebarMenuButton>
            </SidebarContent>
          </Sidebar>
          <SidebarInset>
            <SidebarTrigger label="Toggle refused" />
            <p data-slot="example-asked">{`Asked ${asked}`}</p>
          </SidebarInset>
        </SidebarProvider>
      </div>
      <div data-slot="example-free" style={frame}>
        <SidebarProvider defaultCollapsed>
          {({ isMobile }) => (
            <>
              <Sidebar collapsible="offcanvas" label="Free" side="right">
                <SidebarContent>
                  <SidebarGroup>
                    <SidebarGroupLabel>Group</SidebarGroupLabel>
                    <SidebarGroupContent>
                      <SidebarMenu>
                        <SidebarMenuItem>
                          <SidebarMenuButton size="sm" render={({ props }) => <a {...props} href="#free"><span>Free</span></a>} />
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
                <SidebarFooter stacked actions={<button type="button">Action</button>} trailing={<span>Trailing</span>}>
                  <span>Footer</span>
                </SidebarFooter>
              </Sidebar>
              <SidebarInset>
                <SidebarTrigger label="Toggle free" icon={<Star aria-hidden="true" />} />
                <p data-slot="example-mobile">{isMobile ? "Mobile" : "Desktop"}</p>
              </SidebarInset>
            </>
          )}
        </SidebarProvider>
      </div>
    </div>
  );
}
