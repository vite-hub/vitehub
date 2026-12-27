import { featureIds, features, impliedFeatures } from "@vite-hub/internal/features";
import type { FeatureId } from "@vite-hub/internal/features";

export const catalogHosts = [
  { id: "all", label: "All", experimental: false },
  { id: "cloudflare", label: "Cloudflare", icon: "i-simple-icons-cloudflare", experimental: false },
  { id: "vercel", label: "Vercel", icon: "i-simple-icons-vercel", experimental: false },
  { id: "node", label: "Node", icon: "i-simple-icons-nodedotjs", experimental: false },
  { id: "netlify", label: "Netlify", icon: "i-simple-icons-netlify", experimental: true },
  { id: "deno", label: "Deno", icon: "i-simple-icons-deno", experimental: true },
] as const;

export type CatalogHostOption = (typeof catalogHosts)[number];
export type CatalogHost = CatalogHostOption["id"];
export type CatalogDeploymentHost = Exclude<CatalogHost, "all">;

export interface CatalogSectionSupport {
  supported: boolean | null;
  experimental: boolean;
  needsConfig: boolean;
  provider: string | null;
}

export interface CatalogGroupInput<TSection extends { id: string }> {
  category: string;
  sections: readonly TSection[];
}

export interface FilteredCatalogSection<TSection extends { id: string }> {
  section: TSection;
  support: CatalogSectionSupport;
}

export interface FilteredCatalogGroup<TSection extends { id: string }> {
  category: string;
  sections: FilteredCatalogSection<TSection>[];
}

const featureIdSet = new Set<string>(featureIds);

const sectionFeatureAliases: Readonly<Record<string, FeatureId>> = {
  agents: "agent",
  cms: "content",
  logs: "observability",
  "rate-limit": "rateLimit",
  "web-push": "webPush",
  workflows: "workflow",
};

const experimentalFeatureHosts: Partial<Record<FeatureId, readonly CatalogDeploymentHost[]>> = {
  browser: ["cloudflare"],
  email: ["cloudflare", "vercel"],
  realtime: ["cloudflare"],
};

const experimentalAcrossCloudHosts = new Set<FeatureId>(["browser", "email", "realtime"]);
const webhooksHosts = new Set<CatalogDeploymentHost>(["cloudflare", "vercel", "node"]);

export function isCatalogHost(value: unknown): value is CatalogHost {
  return typeof value === "string" && catalogHosts.some(host => host.id === value);
}

export function catalogHostOption(host: CatalogHost): CatalogHostOption {
  return catalogHosts.find(option => option.id === host) ?? catalogHosts[0];
}

export function sectionFeatureId(sectionId: string): FeatureId | undefined {
  if (sectionId in sectionFeatureAliases) return sectionFeatureAliases[sectionId];
  return featureIdSet.has(sectionId) ? (sectionId as FeatureId) : undefined;
}

export function catalogSectionSupport(sectionId: string, host: CatalogHost): CatalogSectionSupport {
  const featureId = sectionFeatureId(sectionId);
  if (host === "all") {
    return {
      supported: null,
      experimental: featureId !== undefined && experimentalAcrossCloudHosts.has(featureId),
      needsConfig: false,
      provider: null,
    };
  }
  if (sectionId === "webhooks") {
    return { supported: webhooksHosts.has(host), experimental: false, needsConfig: host === "vercel", provider: null };
  }
  if (!featureId) {
    return { supported: null, experimental: false, needsConfig: false, provider: null };
  }
  if (featureId === "browser" && (host === "netlify" || host === "deno")) {
    return { supported: true, experimental: true, needsConfig: true, provider: "Remote CDP" };
  }
  const support = features[featureId].hosts[host];
  if (support.level === "unsupported") {
    return { supported: false, experimental: false, needsConfig: false, provider: null };
  }
  const implied = impliedFeatures([featureId]).map(id => features[id].hosts[host]);
  if (implied.some(entry => entry.level === "unsupported")) {
    return { supported: false, experimental: false, needsConfig: false, provider: null };
  }
  const needsConfig = support.level === "explicit" || implied.some(entry => entry.level === "explicit");
  const experimental = catalogHostOption(host).experimental
    || (experimentalFeatureHosts[featureId]?.includes(host) ?? false);
  return {
    supported: true,
    experimental,
    needsConfig,
    provider: support.display,
  };
}

export function filterCatalogGroups<TSection extends { id: string }>(
  groups: readonly CatalogGroupInput<TSection>[],
  host: CatalogHost,
): FilteredCatalogGroup<TSection>[] {
  return groups
    .filter(group => group.category !== "Start")
    .map(group => ({
      category: group.category,
      sections: group.sections
        .map(section => ({
          section,
          support: catalogSectionSupport(section.id, host),
        }))
        .filter(item => item.support.supported !== false),
    }))
    .filter(group => group.sections.length > 0);
}
