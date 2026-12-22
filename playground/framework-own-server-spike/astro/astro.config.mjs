// @ts-check
import { fileURLToPath } from 'node:url';
import replace from '@rollup/plugin-replace';
import { defineConfig } from 'astro/config';
import { vitehub } from './bridge/astro.ts';

export default defineConfig({
  output: 'server',
  adapter: vitehub({ kv: true }),
  integrations: [{
    name: 'stats-prerender',
    hooks: {
      // The page that reads KV is prerendered in plain Node, where a Cloudflare KV binding does not exist.
      'astro:route:setup': ({ route }) => {
        if (route.component.endsWith('stats.astro')) route.prerender = process.env.VITEHUB_HOST !== 'cloudflare';
      },
    },
  }],
  vite: {
    plugins: [replace({ include: ['**/server/api/**'], preventAssignment: true, values: { __USER_PLUGIN__: JSON.stringify('from-the-user-plugin') } })],
    resolve: { alias: { '~shared': fileURLToPath(new URL('./shared', import.meta.url)) } },
    define: { __APP_LABEL__: JSON.stringify('from-the-define') },
    nitro: { routeRules: { '/api/config': { headers: { 'x-user-nitro': 'from-the-nitro-key' } } } },
  },
});
