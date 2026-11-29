export const vercelCredentialEnv = {
  token: { names: ['VITE_SANDBOX_TOKEN', 'VERCEL_TOKEN'], secret: true },
  teamId: { names: ['VITE_SANDBOX_TEAM_ID', 'VERCEL_TEAM_ID'], secret: false },
  projectId: { names: ['VITE_SANDBOX_PROJECT_ID', 'VERCEL_PROJECT_ID'], secret: false },
} as const

/**
 * True when a build can see no Vercel Sandbox credentials: no `token`, `teamId`, or `projectId` in the options, none of
 * their env names, no `VERCEL_OIDC_TOKEN`, and the build does not run on Vercel, where the deployment gets an OIDC token.
 */
export function lacksVercelCredentialsAtBuild(
  options: { token?: string, teamId?: string, projectId?: string },
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (env.VERCEL || env.VERCEL_OIDC_TOKEN?.trim()) return false
  return (['token', 'teamId', 'projectId'] as const).every(option =>
    !options[option]?.trim() && vercelCredentialEnv[option].names.every(name => !env[name]?.trim()))
}
