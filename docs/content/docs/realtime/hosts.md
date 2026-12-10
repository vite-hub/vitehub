---
title: Realtime hosts
description: What each Realtime room driver supports, and what happens to notices, requests, and people on Cloudflare, memory, Redis, and Postgres.
navigation.title: Hosts
navigation.order: 5
icon: i-lucide-cloud-cog
---

## Capabilities

This table lists what each room driver supports. `useRealtime(name).capabilities` reports the driver of the running app, with a reason for each `false` flag. A test checks the table against the drivers.

Cloudflare keeps every room in one Durable Object. Memory keeps rooms in one process. Redis and Postgres keep rooms in the memory of each instance and share them through a bus. See [Share rooms across Node instances](/docs/realtime/configure#share-rooms-across-node-instances) to choose a bus.

| Capability | Cloudflare | Memory | Postgres | Redis |
| --- | --- | --- | --- | --- |
| `crossInstanceNotices` | Yes. One Durable Object holds every room. | No. A browser on another instance does not get the notice. | Yes | Yes |
| `crossInstanceRequests` | Yes. One Durable Object holds every room. | No. A browser on another instance is not in the room. | No. The bus does not route a request yet. | No. The bus does not route a request yet. |
| `noticeReplay` | No. A room keeps no notice history. | No. A room keeps no notice history. | No. A room keeps no notice history. | No. A room keeps no notice history. |
| `people` | Yes | Yes | Yes. An instance reads the people of a room that is open on it. | Yes. An instance reads the people of a room that is open on it. |
| `request` | Yes | Yes | Yes | Yes |

## What to do when a flag is false

- `crossInstanceNotices`: set `REDIS_URL`, or use a Postgres Default Database, to share rooms. The default `auto` driver picks one of them.
- `crossInstanceRequests`: with Redis or Postgres, `room.request()` returns `REALTIME_ROOM_ELSEWHERE` when no browser of this instance is in the room. Send the browser and the caller to the same instance, such as with sticky sessions, or deploy to Cloudflare. See [REALTIME_ROOM_ELSEWHERE](/docs/realtime/diagnostics/realtime_room_elsewhere). With Memory, one process holds every room, and a request to a room with no browser returns `REALTIME_ROOM_EMPTY`.
- `noticeReplay`: a browser that joins later does not get earlier notices. Load the current data when a page joins.

## Notices and `delivered`

`room.notify()` returns `{ delivered }`, the number of browsers that this server reached. With Redis or Postgres the notice also reaches the other instances, and `delivered` does not count them.

For the calls on a room, see [Requests to a browser](/docs/realtime/presence#requests-to-a-browser) and [Notices to every browser](/docs/realtime/presence#notices-to-every-browser).
