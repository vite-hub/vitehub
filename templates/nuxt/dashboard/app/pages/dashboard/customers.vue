<script setup lang="ts">
import { UsersIcon } from "@lucide/vue"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

definePageMeta({ layout: "dashboard" })
useSeoMeta({ title: "Customers" })

const { data: customers } = await useFetch("/api/dashboard/customers", { default: () => [] })
const { locale } = useLocale()
</script>

<template>
  <div class="mx-auto flex w-full max-w-5xl flex-col gap-4">
    <Empty v-if="!customers.length" class="border">
      <EmptyHeader>
        <EmptyMedia><UsersIcon aria-hidden="true" /></EmptyMedia>
        <EmptyTitle>{{ t`No customers yet` }}</EmptyTitle>
        <EmptyDescription>{{ t`A customer appears here after their first message.` }}</EmptyDescription>
      </EmptyHeader>
    </Empty>
    <div v-else class="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{{ t`Name` }}</TableHead>
            <TableHead class="max-sm:hidden">{{ t`Company` }}</TableHead>
            <TableHead class="text-end">{{ t`Messages` }}</TableHead>
            <TableHead class="text-end max-sm:hidden">{{ t`Last message` }}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="customer in customers" :key="customer.id">
            <TableCell>
              <div class="font-medium">{{ customer.name }}</div>
              <div class="text-xs text-muted-foreground">{{ customer.email }}</div>
            </TableCell>
            <TableCell class="max-sm:hidden">{{ customer.company || "-" }}</TableCell>
            <TableCell class="text-end tabular-nums">{{ customer.feedback }}</TableCell>
            <TableCell class="text-end text-muted-foreground tabular-nums max-sm:hidden"><NuxtTime v-if="customer.lastAt" :datetime="customer.lastAt" :locale="locale" date-style="medium" /><template v-else>-</template></TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  </div>
</template>
