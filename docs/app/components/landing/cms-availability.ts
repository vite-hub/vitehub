export function cmsAvailability(version: string, dev: boolean) {
  if (version !== "0.13.0") return "released";
  return dev ? "checkout" : "preview";
}
