import { expect, it } from "vitest"

import { encryptPayload, fromBase64Url, isPushSubscription, toBase64Url } from "../src/web-push.ts"
import { keys as browser } from "./browser.ts"

it("encrypts as RFC 8291 does, byte for byte", async () => {
  const asPublic = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
  const raw = fromBase64Url(asPublic)
  const jwk = { kty: "EC", crv: "P-256", d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", x: toBase64Url(raw.slice(1, 33)), y: toBase64Url(raw.slice(33)), ext: true }
  const keys = {
    privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
    publicKey: await crypto.subtle.importKey("raw", raw, { name: "ECDH", namedCurve: "P-256" }, true, []),
  }
  const body = await encryptPayload(
    browser,
    new TextEncoder().encode("When I grow up, I want to be a watermelon"),
    { keys, salt: fromBase64Url("DGv6ra1nlYgDCS1FRnbzlw") },
  )
  expect(toBase64Url(body)).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")
})

it.each([
  ["https://fcm.googleapis.com/fcm/send/a", true],
  ["https://updates.push.services.mozilla.com/wpush/v2/a", true],
  ["https://web.push.apple.com/a", true],
  ["https://wns2-par02p.notify.windows.com/w/?token=a", true],
  ["https://push.example.com/a", false],
  ["http://fcm.googleapis.com/a", false],
  ["https://fcm.googleapis.com:8443/a", false],
  ["https://fcm.googleapis.com.example.com/a", false],
  ["https://evilpush.apple.com/a", false],
  ["https://127.0.0.1/a", false],
])("takes %s: %s", async (endpoint, valid) => {
  expect(await isPushSubscription({ endpoint, ...browser })).toBe(valid)
})

it("refuses keys of the wrong length", async () => {
  expect(await isPushSubscription({ endpoint: "https://web.push.apple.com/a", ...browser, auth: "AA" })).toBe(false)
})
