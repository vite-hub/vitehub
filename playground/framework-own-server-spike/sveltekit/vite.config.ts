import { fileURLToPath } from 'node:url';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { vitehub } from './bridge/sveltekit.ts';

export default defineConfig({
	plugins: [sveltekit({ adapter: vitehub({ kv: true }) })],
	resolve: { alias: { '~shared': fileURLToPath(new URL('./shared', import.meta.url)) } },
	define: { __APP_LABEL__: JSON.stringify('from-the-define') },
	nitro: { routeRules: { '/api/config': { headers: { 'x-user-nitro': 'from-the-nitro-key' } } } }
});
