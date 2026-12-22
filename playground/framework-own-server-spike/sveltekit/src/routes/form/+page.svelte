<script lang="ts">
	let { form } = $props();
</script>

<main>
	<form method="POST"><input name="name" /><button>send</button></form>
	{#if form}<p id="greeting">greeting:{form.greeting}</p>{/if}
</main>
