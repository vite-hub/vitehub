export const rpcRoute = "**/_vitehub/rpc/*";

export function rpcCall(route) {
  const { pathname } = new URL(route.request().url());
  return { operation: pathname.slice(pathname.lastIndexOf("/") + 1), input: route.request().postDataJSON() ?? {} };
}

export function rpcOutput(route, operation, output) {
  return route.fulfill({ json: { changed: "no", durationMs: 0, ok: true, operation, output } });
}

export function rpcFailure(route, operation, { message, ...failure }) {
  return route.fulfill({ status: failure.status, json: { changed: "no", durationMs: 0, failure: { ...failure, why: message }, ok: false, operation } });
}
