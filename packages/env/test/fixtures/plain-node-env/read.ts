import appEnv from "./env.ts"

const { accessToken, blueskyHandle, firehoseEnabled, maxDetectsPerHour } = appEnv.useServerEnv()
process.stdout.write(JSON.stringify({ accessToken: accessToken.unseal(), blueskyHandle: blueskyHandle ?? null, firehoseEnabled, maxDetectsPerHour }))
