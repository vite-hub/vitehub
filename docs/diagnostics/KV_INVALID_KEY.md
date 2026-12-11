---
description: "Fix KV_INVALID_KEY in ViteHub. The key is empty, has a . or .. segment, or has a NUL character. Use a key with at least one plain segment, such as users:alice."
seo.title: "KV_INVALID_KEY: Empty keys, dot segments, and NUL"
---

A keyed `kv` call, such as `kv.get()` or `kv.set()`, returns `KV_INVALID_KEY`.

## Why it happens

The key is empty, such as `''` or `':'`, has a `.` or `..` segment, such as `'a/../b'`, has a NUL character (`\u0000`) anywhere in the input, or contains an unpaired UTF-16 surrogate. Both `/` and `:` separate segments. KV returns this code before any provider call. Older versions could pass keys with NUL characters to the provider: Redis can keep them, `fs-lite` and Postgres reject them, and libSQL cuts the key at the NUL character.

## Fix it

Use a key such as `users:alice`. For well-formed request text, use `` `users:id-${encodeURIComponent(text)}` ``. The `id-` prefix keeps the last segment valid even when `text` is empty, `.` or `..`, and `encodeURIComponent()` writes a NUL character as `%00`.

## Migrate keys before you upgrade

Older versions could write empty keys and keys with dot segments through atomic operations even when ordinary reads rejected them. The new validation blocks atomic reads and deletes too. Keys that a provider kept with a NUL character are no longer accessible through keyed KV calls.

Pause writes and back up each affected store. On the old version, use `kv.list()` on each store and check for empty keys, `.` and `..` segments, and NUL characters. Use the provider's tools to list keys if needed. For each match, rename it to an unused valid key with the provider's tools. Keep its value and expiry, then update the app code that uses the old key. If you already upgraded, you can still rename or remove these entries directly in the provider. Do not clear the store to remove individual keys.

- For `database`, change the `key` in `vitehub_kv` for the matching `namespace`. Leave `value` and `expires_at` unchanged.
- For Redis or Upstash, rename the full provider key, keeping the store's base prefix. Use `RENAMENX` so you do not overwrite an existing key.
- For Deno KV, the provider key is an array with one string. Move the entry to a new one-string key and keep its remaining lifetime. For `fs-lite`, move the value and its expiry metadata together.
