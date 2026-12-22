<script lang="ts">
	let count = $state(0);
</script>

<main>
	<p id="hmr">hmr-text-0</p>
	<button id="count" onclick={() => count++}>clicks:{count}</button>
</main>
