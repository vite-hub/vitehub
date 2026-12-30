/**
 * The optional link from the Console to the site that it belongs to. The Console server writes it into the page
 * (`@vite-hub/console`, `src/page.ts`), so it is there before sign-in. A page without it has no link.
 */
export function consoleHomeLink(): { href: string, label: string } | undefined {
  const meta = document.querySelector('meta[name="vitehub-console-home-link"]')
  const href = meta?.getAttribute("data-href")
  const label = meta?.getAttribute("content")
  return href && label ? { href, label } : undefined
}
