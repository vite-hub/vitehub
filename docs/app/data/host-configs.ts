import type { FeatureId } from "@vite-hub/internal/features";

import type { HostConfigs } from "../utils/host-config";

export const hostConfigs: Partial<Record<FeatureId, HostConfigs>> = {};
