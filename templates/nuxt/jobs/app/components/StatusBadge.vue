<script setup lang="ts">
import { Badge, type BadgeVariant } from "@/components/ui/badge"

defineProps<{ status: string }>()

const variants: Record<string, BadgeVariant> = { passed: "success", failed: "error", running: "info", skipped: "warning" }
</script>

<template>
  <Badge :variant="variants[status] ?? 'default'">
    {{ status }}
  </Badge>
</template>
