---
description: Remove embedded username and password credentials from a Connection fetch URL and configure authentication on the provider.
---

## How to fix it

Pass a URL such as `https://api.example.com/items` to `useConnection().fetch()`. Remove the username, password, and `@` before the host. Configure authentication on the Connection provider.
