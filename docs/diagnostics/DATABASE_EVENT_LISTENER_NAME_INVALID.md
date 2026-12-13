---
description: "Fix DATABASE_EVENT_LISTENER_NAME_INVALID by renaming the file in server/events to use lowercase letters, digits and dashes."
---

Start the file name with a lowercase letter or digit. The rest of the name can also contain dashes. For example, rename `server/events/notifyTeam.ts` to `server/events/notify-team.ts`.

Keep the name stable after the first deployment. ViteHub uses it to find the listener when it retries a delivery.
