export function useTheme() {
  return useCookie<"light" | "dark" | "system">("theme", { default: () => "system", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" })
}
