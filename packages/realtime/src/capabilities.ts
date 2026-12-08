import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

/**
 * What the room driver of the app can do. Read it from `useRealtime(name).capabilities`.
 *
 * - `request`: `room.request()` asks the one browser in a room.
 * - `crossInstanceRequests`: `room.request()` reaches a browser that is connected to another server instance.
 * - `crossInstanceNotices`: `room.notify()` reaches the browsers that are connected to another server instance.
 * - `noticeReplay`: a browser that joins later gets the notices that it missed.
 * - `people`: `room.people()` reads who is in a room from the server.
 */
export type RealtimeCapabilities = Readonly<{
  crossInstanceNotices: boolean
  crossInstanceRequests: boolean
  noticeReplay: boolean
  people: boolean
  request: boolean
}>

const noReplay = "A room keeps no notice history. A room with no browser drops the notice, so load the current data when a page joins."

export const cloudflareCapabilities: RealtimeCapabilities = defineDriverCapabilities("cloudflare", {
  crossInstanceNotices: true,
  crossInstanceRequests: true,
  noticeReplay: false,
  people: true,
  request: true,
}, {
  crossInstanceNotices: "One Durable Object holds every room, so each Worker reaches the same browsers.",
  crossInstanceRequests: "One Durable Object holds every room, so each Worker reaches the same browsers.",
  noticeReplay: noReplay,
  people: "The Durable Object reads the people from the awareness of the open room. After it wakes from hibernation, `people()` lists no one for the sockets that stayed open, until the browser reconnects.",
})

export const memoryCapabilities: RealtimeCapabilities = defineDriverCapabilities("memory", {
  crossInstanceNotices: false,
  crossInstanceRequests: false,
  noticeReplay: false,
  people: true,
  request: true,
}, {
  crossInstanceNotices: "The memory driver keeps rooms in one process, so a browser on another instance does not get the notice. Set `REDIS_URL`, or use a Postgres Default Database, to share rooms.",
  crossInstanceRequests: "The memory driver keeps rooms in one process, so a browser on another instance is not in the room. Run one instance, or deploy to Cloudflare.",
  noticeReplay: noReplay,
})

const busPeople = (bus: string) => `An instance reads the people of a room that is open on it. The ${bus} bus shares the awareness of the other instances while the room is open here. A room that no browser of this instance joined returns no people.`

const busRequests = (bus: string) => `The ${bus} bus carries room updates and notices, but it does not route a request to another instance yet. A browser on another instance returns \`REALTIME_ROOM_ELSEWHERE\`. Route the browser and the caller to the same instance, such as with sticky sessions.`

export const postgresCapabilities: RealtimeCapabilities = defineDriverCapabilities("postgres", {
  crossInstanceNotices: true,
  crossInstanceRequests: false,
  noticeReplay: false,
  people: true,
  request: true,
}, {
  crossInstanceRequests: busRequests("Postgres"),
  noticeReplay: noReplay,
  people: busPeople("Postgres"),
})

export const redisCapabilities: RealtimeCapabilities = defineDriverCapabilities("redis", {
  crossInstanceNotices: true,
  crossInstanceRequests: false,
  noticeReplay: false,
  people: true,
  request: true,
}, {
  crossInstanceRequests: busRequests("Redis"),
  noticeReplay: noReplay,
  people: busPeople("Redis"),
})
