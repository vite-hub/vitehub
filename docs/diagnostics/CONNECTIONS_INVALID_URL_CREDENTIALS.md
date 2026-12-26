---
description: Remove credentials from a Connection request URL.
---

## How to fix it

Pass a URL such as `https://api.example.com/items` to `useConnection().fetch()`. Remove the username, password, and `@` before the host. Configure authentication on the Connection provider.
