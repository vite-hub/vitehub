<script setup lang="ts">
import { Button } from "@vite-hub/ui";
const retried = ref(false);
</script>

<template>
  <div class="mx-auto max-w-md rounded-xl border border-default bg-default p-4 text-sm sm:p-5">
    <div class="flex items-center justify-between gap-2">
      <code class="text-highlighted">order.paid</code>
      <span class="text-xs text-muted">Example</span>
    </div>
    <table class="mt-3 w-full text-left" aria-label="Example deliveries for order.paid">
      <tbody>
        <tr class="h-11 border-t border-default">
          <th scope="row" class="font-mono text-xs font-normal">send-receipt</th>
          <td class="text-right">Sent</td>
          <td />
        </tr>
        <tr class="h-11 border-t border-default">
          <th scope="row" class="font-mono text-xs font-normal">update-stock</th>
          <td class="text-right" aria-live="polite" :class="retried ? 'text-success' : 'text-error'">
            {{ retried ? 'Sent' : 'Failed' }}
          </td>
          <td class="w-px pl-3">
            <Button
              variant="outline"
              :label="retried ? 'Reset' : 'Retry'"
              :aria-label="retried ? 'Reset example' : 'Retry update-stock'"
              @click="retried = !retried"
            />
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
