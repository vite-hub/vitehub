<script lang="ts">
  import { AuthPermission, useAbility, useUserSession } from "../../auth/src/svelte.svelte.ts"
  import { adasPost } from "./auth-framework.ts"

  import type { AbilityView, SessionView } from "./auth-framework.ts"

  let { report }: { report: (views: { ability: AbilityView, session: SessionView }) => void } = $props()
  const session = useUserSession()
  const ability = useAbility()
  report({ ability, session })
</script>

<p>{session.ready ? session.user?.name ?? "signed out" : "pending"} <AuthPermission check="posts.edit" args={[adasPost]}>can edit{#snippet denied(refusal)}denied:{refusal.code}{/snippet}</AuthPermission></p>
