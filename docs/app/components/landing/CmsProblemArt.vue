<script setup lang="ts">
defineProps<{ scene: string }>();
</script>

<template>
  <svg viewBox="0 0 152 94" class="mb-5 w-36" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
    <defs>
      <pattern :id="`hatch-${scene}`" width="4" height="4" patternUnits="userSpaceOnUse">
        <path d="M0 4 4 0" stroke-width=".8" />
      </pattern>
    </defs>
    <g :fill="`url(#hatch-${scene})`" stroke="none">
      <path d="M10 80q48-7 125-2l-8 4-64 4-51-2z" />
    </g>
    <g v-if="scene === 'ticket'" transform="rotate(-12 74 47)">
      <path fill="currentColor" d="M12 25h119v17a9 9 0 0 0 0 18v15H12V60a9 9 0 0 0 0-18Z" />
      <path fill="var(--ui-bg)" d="M9 21h119v17a9 9 0 0 0 0 18v15H9V56a9 9 0 0 0 0-18Z" />
      <path d="M95 21v50" stroke-dasharray="3 4" />
      <path d="M31 33h22m-22 8h51m-51 6h37m-37 12h51" />
      <circle cx="110" cy="46" r="9" fill="var(--ui-error)" stroke="none" />
      <path d="M110 41v6l4 2" stroke="var(--ui-bg)" />
    </g>
    <g v-else-if="scene === 'preview'">
      <rect x="10" y="12" width="103" height="63" rx="5" fill="var(--ui-bg)" />
      <path d="M10 24h103M17 18h1m5 0h1m5 0h1" />
      <circle cx="79" cy="42" r="13" fill="var(--ui-error)" stroke="none" />
      <path d="M11 63 36 39l17 15 9-7 30 27H14Z" :fill="`url(#hatch-${scene})`" />
      <rect x="90" y="31" width="43" height="51" rx="4" fill="currentColor" />
      <rect x="86" y="28" width="43" height="51" rx="4" fill="var(--ui-bg)" />
      <path d="M100 34h15M87 64l13-14 9 9 6-7 13 12m-41 5h41" />
      <path d="m55 36 26 18m0-18L55 54" stroke-width="3" />
    </g>
    <g v-else-if="scene === 'feedback'">
      <path d="M49 10h66q6 0 6 6v26q0 6-6 6H89L75 58V48H49Z" :fill="`url(#hatch-${scene})`" />
      <path d="M14 24h62q6 0 6 6v26q0 6-6 6H47L27 76V62H14q-6 0-6-6V30q0-6 6-6Z" fill="var(--ui-bg)" />
      <path d="M20 36h48m-48 8h35m-35 8h19" />
      <path d="M69 44h59q6 0 6 6v15q0 6-6 6h-7v10l-18-10H69q-6 0-6-6V50q0-6 6-6Z" fill="var(--ui-error)" stroke="none" />
      <path d="M86 57h.1m12 0h.1m12 0h.1" stroke="var(--ui-bg)" stroke-width="5" />
    </g>
    <g v-else>
      <path d="M12 36h26m-16 8h27M7 53h29m-4 9h11m66-35h21m-29 8h17m-12 26h31" />
      <path d="M43 14h61v5H43zm0 61h61v5H43z" fill="currentColor" />
      <path d="M50 19c0 21 18 21 18 28S50 54 50 75h47c0-21-19-21-19-28s19-7 19-28Z" fill="var(--ui-bg)" />
      <path d="M55 22q0 10 8 15m29 35q0-8-7-13" />
      <path d="M61 30h28L73 44Zm-4 42 16-10 16 10Z" fill="var(--ui-error)" stroke="none" />
      <path d="M73 44v16" stroke="var(--ui-error)" stroke-dasharray="1 3" />
    </g>
  </svg>
</template>
