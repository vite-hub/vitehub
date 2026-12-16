import type { AuthConsole, AuthConsoleErrorCode, AuthConsoleHostOptions, AuthConsoleMutation } from "@vite-hub/auth/console-runtime";
import type { OperationContext } from "@vite-hub/internal/operations";
import type { Result, ResultError } from "@vite-hub/runtime";
import { getAuthConsoleForRequest } from "@vite-hub/auth/server";
import { consoleImpersonation, consolePerson, readConsoleAccessUser, type ConsoleAccess } from "../../console/runtime/server/access.ts";
import { consoleRequestError, type ConsoleRequestEvent } from "../../console/runtime/server/request.ts";
import { getConsoleSections } from "../../console/runtime/server/sections.ts";

const statuses: Record<AuthConsoleErrorCode, number> = {
  AUTH_CONSOLE_INVALID_REQUEST: 400,
  AUTH_CONSOLE_FORBIDDEN: 403,
  AUTH_CONSOLE_NOT_FOUND: 404,
  AUTH_CONSOLE_UNAVAILABLE: 409,
  AUTH_CONSOLE_PROVIDER_FAILED: 502,
};

/** An Auth Console failure as the error of an operation: its code, why, fix, and the HTTP status of the code. */
export function authConsoleFailure(error: ResultError<AuthConsoleErrorCode>): Error {
  if (error.code === "AUTH_CONSOLE_PROVIDER_FAILED")
    globalThis.console.error("[vitehub] Auth Console operation failed.", error.cause);
  return Object.assign(error, { statusCode: statuses[error.code], statusMessage: error.why });
}

function isRequestEvent(event: unknown): event is ConsoleRequestEvent {
  return event instanceof Object && "~standard" in event;
}

export type AuthOperationContext = Omit<OperationContext, "access"> & { access: ConsoleAccess };

async function operationAuthConsole(context: AuthOperationContext): Promise<{ api: AuthConsole; request: Request }> {
  if (!getConsoleSections().includes("auth")) throw consoleRequestError(404, "Auth section not found.");
  const { access, request } = context;
  if (!request) throw consoleRequestError(400, "Auth management needs the request of the call.");
  const host: AuthConsoleHostOptions = { impersonation: consoleImpersonation() };
  const email = consolePerson(access)?.email;
  if (access.via === "console" && email) host.actor = { email };
  const api = getAuthConsoleForRequest(request, isRequestEvent(context.event) ? context.event : undefined, host);
  return { api, request };
}

/** Runs one read of the Auth section, such as `auth.users`, and returns its data. */
export async function runAuthConsoleRead<T>(
  context: AuthOperationContext,
  read: (api: AuthConsole, request: Request) => Promise<Result<T, AuthConsoleErrorCode>>,
): Promise<T> {
  const { api, request } = await operationAuthConsole(context);
  const [error, data] = await read(api, request);
  if (error) throw authConsoleFailure(error);
  return data;
}

/**
 * Runs one action of the Auth section, such as `auth.ban`, and returns its record: the action, the actor, and the
 * target. Better Auth runs it as an app user: the signed Console person's app account, or the browser's app session of
 * an open development Console. A CLI call names no person, so it cannot run one.
 */
export async function runAuthConsoleAction(context: AuthOperationContext, mutation: AuthConsoleMutation): Promise<unknown> {
  const { access } = context;
  if (access.via === "cli")
    throw consoleRequestError(403, "Auth changes run as an app user, and a CLI call names no person. Run them from the ViteHub Console, where you act as your app account.", "CONSOLE_ACCESS_DENIED");
  if (access.via === "console" && !consolePerson(access)?.email)
    throw consoleRequestError(403, "Auth changes run as the app user with the email of your Console account, and your Console account has no email. Add an email to it, or sign in with GitHub.", "CONSOLE_ACCESS_DENIED");
  if (access.via === "console" && mutation.action === "setRole" && readConsoleAccessUser(access)?.emailVerified !== true)
    throw consoleRequestError(403, "Verify your Console email before changing app roles.", "CONSOLE_ACCESS_DENIED");
  const { api, request } = await operationAuthConsole(context);
  const [error, response] = await api.execute(mutation, request);
  if (error) throw authConsoleFailure(error);
  return await response.json();
}

/** `auth.set-sign-up-mode`: choose who may sign up. It runs as the app user of the Console person, like the other Auth changes. */
export async function runAuthConsoleSignUpMode(context: AuthOperationContext, mode: "invite" | "open"): Promise<{ mode: "invite" | "open" }> {
  const { access } = context;
  if (access.via === "cli")
    throw consoleRequestError(403, "Auth changes run as an app user, and a CLI call names no person. Run them from the ViteHub Console, where you act as your app account.", "CONSOLE_ACCESS_DENIED");
  if (access.via === "console" && readConsoleAccessUser(access)?.emailVerified !== true)
    throw consoleRequestError(403, "Verify your Console email before changing who may sign up.", "CONSOLE_ACCESS_DENIED");
  const { api, request } = await operationAuthConsole(context);
  const [error, data] = await api.setSignUpMode(mode, request);
  if (error) throw authConsoleFailure(error);
  return data;
}

/**
 * `auth.impersonate` and `auth.stop-impersonating`: check the call and answer the app path to open, `/`. The Console
 * calls them as the member before it signs an `impersonate` Site access token, and the app's `/_vitehub/site` starts or
 * stops the impersonation with the browser's app session, which must belong to the email of the token.
 */
export async function checkImpersonation(context: AuthOperationContext, userId?: string): Promise<{ path: string }> {
  if (!consoleImpersonation()) throw consoleRequestError(404, "Impersonation is off. Set console.impersonation to true to enable it.");
  if (userId === undefined) return { path: "/" };
  const { api, request } = await operationAuthConsole(context);
  const [describeError, description] = await api.describe(request);
  if (describeError) throw authConsoleFailure(describeError);
  const action = description.actions.impersonate;
  if (!action.enabled) throw consoleRequestError(403, action.reason ?? "Impersonation is not available.", "CONSOLE_ACCESS_DENIED");
  const [userError, detail] = await api.user(userId, request);
  if (userError) throw authConsoleFailure(userError);
  if (detail.impersonation && !detail.impersonation.enabled)
    throw consoleRequestError(403, detail.impersonation.reason ?? "Better Auth does not impersonate this user.", "CONSOLE_ACCESS_DENIED");
  return { path: "/" };
}
