/** The Playwright route of every Console operation call: `POST <app>/_vitehub/rpc/<operation>`. */
export const rpcRoute = "**/_vitehub/rpc/*";

/** The operation and input of an intercepted operation call. */
export function rpcCall(route) {
  const { pathname } = new URL(route.request().url());
  return { operation: pathname.slice(pathname.lastIndexOf("/") + 1), input: route.request().postDataJSON() ?? {} };
}

/** Answer an intercepted call with the output of the operation. */
export function rpcOutput(route, operation, output) {
  return route.fulfill({ json: { changed: "no", durationMs: 0, ok: true, operation, output } });
}

/** Answer an intercepted call with the failure `{ status, code, message, ...fields }` of the operation. */
export function rpcFailure(route, operation, { message, ...failure }) {
  return route.fulfill({ status: failure.status, json: { changed: "no", durationMs: 0, failure: { ...failure, why: message }, ok: false, operation } });
}
