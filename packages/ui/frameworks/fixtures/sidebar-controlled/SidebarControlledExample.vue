<script setup lang="ts">
import { Star } from "@lucide/vue";
import { ref } from "vue";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarTrigger } from "../../../registry/sidebar/index.ts";

const collapsed = ref(false);
const asked = ref(0);
const frame = "contain: layout; height: 12rem; overflow: hidden";
</script>

<template>
  <div data-slot="example-sidebar-controlled">
    <button data-slot="example-parent" type="button" @click="collapsed = !collapsed">{{ collapsed ? "Parent: collapsed" : "Parent: open" }}</button>
    <div data-slot="example-bound" :style="frame">
      <SidebarProvider v-model:collapsed="collapsed">
        <Sidebar label="Bound">
          <SidebarContent>
            <SidebarMenuButton href="#bound"><span>Bound</span></SidebarMenuButton>
          </SidebarContent>
        </Sidebar>
        <SidebarInset><SidebarTrigger label="Toggle bound" /></SidebarInset>
      </SidebarProvider>
    </div>
    <div data-slot="example-refused" :style="frame">
      <SidebarProvider :collapsed="false" :open-mobile="false" @update:collapsed="asked += 1" @update:open-mobile="asked += 1">
        <Sidebar label="Refused">
          <SidebarContent>
            <SidebarMenuButton disabled href="#refused"><span>Refused</span></SidebarMenuButton>
          </SidebarContent>
        </Sidebar>
        <SidebarInset>
          <SidebarTrigger label="Toggle refused" />
          <p data-slot="example-asked">Asked {{ asked }}</p>
        </SidebarInset>
      </SidebarProvider>
    </div>
    <div data-slot="example-free" :style="frame">
      <SidebarProvider v-slot="{ isMobile }" default-collapsed>
        <Sidebar collapsible="offcanvas" label="Free" side="right">
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Group</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton size="sm">
                      <template #render="{ props }"><a v-bind="props" href="#free"><span>Free</span></a></template>
                    </SidebarMenuButton>
                    <SidebarMenuSub>
                      <SidebarMenuSubItem>
                        <SidebarMenuSubButton href="#sub" is-active><span>Sub</span></SidebarMenuSubButton>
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
            <template #actions><button type="button">Action</button></template>
            <template #trailing><span>Trailing</span></template>
          </SidebarFooter>
        </Sidebar>
        <SidebarInset>
          <SidebarTrigger label="Toggle free"><template #icon><Star aria-hidden="true" /></template></SidebarTrigger>
          <p data-slot="example-mobile">{{ isMobile ? "Mobile" : "Desktop" }}</p>
        </SidebarInset>
      </SidebarProvider>
    </div>
  </div>
</template>
