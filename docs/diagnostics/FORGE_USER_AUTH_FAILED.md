---
description: GitHub refused the code or refresh token for Forge user authorization.
---

GitHub can refuse the code if it expired or was already used. It can refuse a refresh token if it was revoked. Send the person through GitHub authorization again.

Check that the client ID and secret belong to the same GitHub App. Make sure the redirect URI matches a callback URL of that App.
