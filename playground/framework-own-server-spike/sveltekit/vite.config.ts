import { fileURLToPath } from 'node:url';
import replace from '@rollup/plugin-replace';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { vitehub } from './bridge/sveltekit.ts';

export default defineConfig({
	plugins: [
		sveltekit({ adapter: vitehub({ kv: true }) }),
		replace({ include: ['**/server/api/**'], preventAssignment: true, values: { __USER_PLUGIN__: JSON.stringify('from-the-user-plugin') } })
	],
	resolve: { alias: { '~shared': fileURLToPath(new URL('./shared', import.meta.url)) } },
	define: { __APP_LABEL__: JSON.stringify('from-the-define') },
	nitro: { routeRules: { '/api/config': { headers: { 'x-user-nitro': 'from-the-nitro-key' } } } }
});
