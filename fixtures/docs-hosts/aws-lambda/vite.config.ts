import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'aws-lambda',
      blob: {
        driver: 's3',
        bucket: 'my-bucket',
        region: 'eu-north-1',
      },
    }),
  ],
})
