<script lang="ts">
  import { provideAuthClient } from "../../auth/src/svelte.svelte.ts"
  import AuthProbe from "./AuthProbe.svelte"

  import type { AbilityView, PageInit, SessionView } from "./auth-framework.ts"

  let { init, report }: { init: PageInit, report: (views: { ability: AbilityView, session: SessionView }) => void } = $props()
  provideAuthClient({ client: init.client, session: init.session })
</script>

{#each Array.from({ length: init.components ?? 1 }) as _}<AuthProbe {report} />{/each}
