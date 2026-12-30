import { defineErrors, type Result, type ResultError } from "@vite-hub/runtime";

const errors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/auth/diagnostics",
  codes: {
    AUTH_CONSOLE_INVALID_REQUEST: {
      why: ({ detail }: { detail?: string }) => detail ?? "The Auth Console request does not match its field or pagination contract.",
      fix: "Use a declared field value and a limit from 1 to 100.",
    },
    AUTH_CONSOLE_FORBIDDEN: {
      why: ({ detail }: { detail?: string }) => detail ?? "The app policy or Better Auth session does not permit this action.",
      fix: "Check describe(request) for the disabled action reason and use an app admin session.",
    },
    AUTH_CONSOLE_NOT_FOUND: {
      why: ({ detail }: { detail?: string }) => detail ?? "The requested Auth record or plugin is not available.",
      fix: "Refresh the list and check the Auth Definition's plugins.",
    },
    AUTH_CONSOLE_UNAVAILABLE: {
      why: ({ detail }: { detail?: string }) => detail ?? "Auth does not have the database or plugin API needed for this operation.",
      fix: "Configure a database adapter and the required Better Auth plugin.",
    },
    AUTH_CONSOLE_PROVIDER_FAILED: {
      why: "Better Auth or an app column reader could not complete the operation.",
      fix: "Inspect the server-side cause and check the provider configuration.",
    },
  },
});
export type AuthConsoleErrorCode =
  | "AUTH_CONSOLE_INVALID_REQUEST"
  | "AUTH_CONSOLE_FORBIDDEN"
  | "AUTH_CONSOLE_NOT_FOUND"
  | "AUTH_CONSOLE_UNAVAILABLE"
  | "AUTH_CONSOLE_PROVIDER_FAILED";

export function isAuthConsoleRequestError(cause: unknown): cause is ResultError<AuthConsoleErrorCode> {
  return errors.is(cause) && cause.code !== "AUTH_CONSOLE_PROVIDER_FAILED";
}

export function authConsoleError(status: number, detail: string): ResultError<AuthConsoleErrorCode> {
  const code =
    status === 400
      ? "AUTH_CONSOLE_INVALID_REQUEST"
      : status === 401 || status === 403
        ? "AUTH_CONSOLE_FORBIDDEN"
        : status === 404
          ? "AUTH_CONSOLE_NOT_FOUND"
          : status === 409
            ? "AUTH_CONSOLE_UNAVAILABLE"
            : undefined;
  return code ? errors[code]({ detail }) : errors.AUTH_CONSOLE_PROVIDER_FAILED({ cause: detail });
}

export async function result<T>(run: () => Promise<T>): Promise<Result<T, AuthConsoleErrorCode>> {
  try {
    return [undefined, await run()];
  } catch (cause) {
    if (errors.is(cause)) return [cause, undefined];
    return [errors.AUTH_CONSOLE_PROVIDER_FAILED({ cause }), undefined];
  }
}
