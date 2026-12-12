---
description: "Fix RUNTIME_EVENT_LISTENER_NAME_INVALID by giving a package listener a name that starts with @ and follows ViteHub naming rules."
---

A package registered an event listener with an invalid name. Start the name with `@` followed by a lowercase letter or digit. The remaining characters can also include dashes. For example, Webhooks registers as `@webhooks`.

Keep the name stable so the app can retry saved deliveries.
