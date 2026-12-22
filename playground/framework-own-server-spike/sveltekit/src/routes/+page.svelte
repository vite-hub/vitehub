<script lang="ts">
	let { data } = $props();
</script>

<main>
	<h1>Visits: {data.visits}</h1>
	<pre>{JSON.stringify(data.job)}</pre>
</main>
