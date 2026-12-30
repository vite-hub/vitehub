type SigningKeyPromise = ReturnType<typeof crypto.subtle.importKey>;
const tokenEncoder = /*#__PURE__*/ new TextEncoder();
const maxCachedSigningKeys = 32;
const signingKeyCache = new Map<string, SigningKeyPromise>();

function signingKey(secret: string): SigningKeyPromise {
  const cached = signingKeyCache.get(secret);
  if (cached) {
    signingKeyCache.delete(secret);
    signingKeyCache.set(secret, cached);
    return cached;
  }
  const pending = crypto.subtle
    .importKey("raw", tokenEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
    .catch((error) => {
      if (signingKeyCache.get(secret) === pending) signingKeyCache.delete(secret);
      throw error;
    });
  if (signingKeyCache.size >= maxCachedSigningKeys) {
    const oldest = signingKeyCache.keys().next().value;
    if (oldest !== undefined) signingKeyCache.delete(oldest);
  }
  signingKeyCache.set(secret, pending);
  return pending;
}

export async function signedSessionToken(secret: string, token: string): Promise<string> {
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(secret), tokenEncoder.encode(token)));
  return encodeURIComponent(`${token}.${btoa(String.fromCharCode(...signature))}`);
}
