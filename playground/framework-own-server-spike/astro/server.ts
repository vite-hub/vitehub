// The Node server sits behind a TLS proxy on the same machine, so it may read X-Forwarded-Host and X-Forwarded-Proto.
export default { trustProxy: "loopback" }
