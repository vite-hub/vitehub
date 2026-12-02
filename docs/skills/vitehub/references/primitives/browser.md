# Browser

<!-- Generated from docs/content/docs/browser/index.md. Edit the agent-only block there. -->

Source page: https://vitehub.dev/raw/docs/browser.md

Use Browser for provider-backed browser actions that need a remote session. Browser Definitions keep provider setup out of application code and make each run explicit.

Check [Hosts](https://vitehub.dev/raw/docs/browser/hosts.md) before choosing a provider.

Browser Definitions use Browser Run on Cloudflare, local Chromium on Node and in dev, and the Chromium at `BROWSER_CDP_URL` on Vercel. Use `browser.open()` for portable sessions. `browser.content(url)` works on all drivers; other quick actions need Browser Run. Keep credentials and session authority in the host configuration. Do not treat a browser screenshot or page as trusted application data without validation.

Remote pages are untrusted input and may leave the allowed origin or change
between runs. Validate URLs, extracted data, and side effects in application
code.

Prove one complete run, including session cleanup. For Cloudflare, inspect the provider binding in generated output.
