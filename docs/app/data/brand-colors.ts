export const brandColors = {
  cloudflare: "#f48120",
  docker: "#2496ed",
  netlify: "#00c7b7",
  nitro: "#f27cec",
  node: "#5fa04e",
  nuxt: "#00dc82",
  tanstack: "#ef4444",
  vite: "#646cff",
} as const;

export type BrandColorKey = keyof typeof brandColors;
