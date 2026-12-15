import vitehub from "vite-hub/package.json" with { type: "json" };

const verifiedCmsCliAndRuntimeVersion: string | null = null;

export function cmsAvailability(dev: boolean, version = vitehub.version, verified: string | null = verifiedCmsCliAndRuntimeVersion) {
  if (version === verified) return "released";
  return dev ? "checkout" : "preview";
}

export const cmsCli = `npx create-vitehub@${vitehub.version} journal`;

export function cmsTemplateCommand(released: boolean) {
  return `${released ? cmsCli : "npx create-vitehub journal"} --template cms --yes`;
}
