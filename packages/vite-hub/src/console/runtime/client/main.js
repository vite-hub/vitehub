import "./styles.css";
import "@vite-hub/ui/styles.css";

import { createViteHubUIWithDeferredMotion } from "@vite-hub/ui";
import { createApp, watch } from "vue";
import { createRouter, createWebHistory } from "vue-router";

const ConsoleApp = () => import("../components/console-app.vue");
const ConsoleAppSettings = () => import("../components/console-app-settings.vue");
const ConsoleAuth = () => import("../components/console-auth.vue");
const ConsoleBlob = () => import("../components/console-blob.vue");
const ConsoleCache = () => import("../components/console-cache.vue");
const ConsoleChannels = () => import("../components/console-channels.vue");
const ConsoleDatabase = () => import("../components/console-database.vue");
const ConsoleDefinitions = () => import("../components/console-definitions.vue");
const ConsoleOperationView = () => import("../components/console-operation-view.vue");
const ConsoleEnv = () => import("../components/console-env.vue");
const ConsoleHome = () => import("../components/console-home.vue");
const ConsoleLogs = () => import("../components/console-logs.vue");
const ConsoleKv = () => import("../components/console-kv.vue");
const ConsoleSite = () => import("../components/console-site.vue");
const ConsoleMcpClient = () => import("../components/console-mcp-client.vue");
const ConsoleSkills = () => import("../components/console-skills.vue");
const ConsoleSetup = () => import("../components/console-setup.vue");
const ConsoleWebhooks = () => import("../components/console-webhooks.vue");
import {
  consoleDatabasesSchemaPath,
  consoleDatabasesTablePath,
  consoleMountBase,
  consoleMountPath,
} from "../console-route";
import { consoleSectionRouteName, describeConsoleSectionRoutes, isConsoleSectionId } from "../sections";
import ConsoleIcon from "../components/console-icon.vue";
import App from "./app.vue";
import { consoleAccountViewsKey } from "./account-views";
import { browserConsoleChunkHost, consoleProjectChunkHref, installConsoleRouterChunkRecovery } from "./chunk-recovery";
import { consoleAppearanceKey, consoleDarkSchemeQuery, startConsoleAppearance } from "./appearance";
import { addConsoleIcons, deferLucideIcons } from "./icons";
import { consoleEmbedAllows, isConsoleEmbed, startConsoleEmbed } from "./embed";
import { loadConsolePageTools } from "./page-tools";
import { consoleMcpClientPath, consoleProjectReady, finishConsoleMcpSignIn, openConsoleProject, openConsoleSite, startConsoleAccount, startConsoleProjects, useConsoleProjects } from "./project-session";
import { memoryProjectStorage } from "./projects";
import { consolePendingSectionRoute, consoleSectionsPath, createConsoleSectionLoader, isConsoleSectionRevoked, loadConsoleNavigation, resolveConsoleSectionDeepLink, subscribeConsoleNavigation } from "./sections";

startConsoleEmbed(window.location.search, window.parent === window ? undefined : window.parent);
const pageMode = document.querySelector('meta[name="vitehub-console-mode"]')?.getAttribute("content");
const account = import.meta.env.MODE !== "console-local" && pageMode === "account";
const hostBase = account ? "" : consoleMountBase(window.location.pathname);
const consoleBase = consoleMountPath(hostBase, import.meta.env.BASE_URL);

const appearance = startConsoleAppearance({
  query: window.matchMedia(consoleDarkSchemeQuery),
  root: document.documentElement,
  themeColorDocument: document,
});

/** @type {import("./account-views").ConsoleAccountViews} */
const accountViews = {};
let openedAtOnce = false;

if (account) {
  const boot = document.querySelector("[data-vitehub-boot]")?.getAttribute("data-vitehub-boot") ?? undefined;
  const view = (name, load) => load().then(module => { accountViews[name] = module.default; }, () => undefined);
  const views = boot === "shell"
    ? [
        view("shell", () => import("../components/console-account-shell.vue")),
        ...(/^\/team\/?$/.test(window.location.pathname) ? [view("team", () => import("../components/console-account-team.vue")), import("./account").then(module => module.earlyConsoleTeam.start(), () => undefined)] : []),
        ...(/^\/team-settings\/?$/.test(window.location.pathname) ? [view("teamSettings", () => import("../components/console-account-team-settings.vue"))] : []),
        ...(/^\/env-values\/?$/.test(window.location.pathname) ? [view("envValues", () => import("../components/console-account-env.vue"))] : []),
        ...(window.location.pathname.replace(/\/+$/, "") === `${consoleBase.replace(/\/+$/, "")}${consoleMcpClientPath}` ? [view("mcpClient", () => import("../components/console-mcp-client.vue"))] : []),
        ...(/^\/trash\/?$/.test(window.location.pathname) ? [view("trash", () => import("../components/console-account-trash.vue"))] : []),
        ...(/^\/settings\/?$/.test(window.location.pathname) ? [view("settings", () => import("../components/console-account-settings.vue")), import("./account").then(module => module.earlyConsoleSignInState.start(), () => undefined)] : []),
      ]
    : boot === "sign-in" || boot === "invite"
      ? [view("signIn", () => import("../components/console-account-sign-in.vue")), import("./account").then(module => module.loadConsoleSignInMethods(), () => undefined)]
      : [];
  const [address] = await Promise.all([
    startConsoleAccount({ boot, home: consoleBase, navigate: (url) => window.location.assign(url), pageOrigin: window.location.origin, pathname: window.location.pathname, search: window.location.search, hash: window.location.hash, showPath: (path) => {
      if (window.location.pathname + window.location.hash !== path) window.history.pushState(null, "", path);
    } }),
    ...views,
  ]);
  const projects = useConsoleProjects();
  if (projects.gate.value.kind === "site") void openConsoleSite();
  else if (projects.gate.value.kind === "mcp-callback") void finishConsoleMcpSignIn();
  else if (projects.gate.value.kind === "opening") {
    const opening = openConsoleProject().catch(() => undefined);
    openedAtOnce = projects.gate.value.kind === "ready";
    setTimeout(() => {
      void import("../components/console-account-menu.vue").catch(() => undefined);
      void import("../components/console-account-link.vue").catch(() => undefined);
      if (window.location.pathname === consoleBase) void ConsoleHome().catch(() => undefined);
    });
    await Promise.race([opening, consoleProjectReady(), new Promise(resolve => setTimeout(resolve, 2_500))]);
  }
  watch(() => projects.gate.value.kind, (kind) => {
    const view = kind === "ready" ? "app" : ["home", "empty", "setup", "problem"].includes(kind) ? "shell" : undefined;
    if (view) document.cookie = `vitehub-console-view=${view}; Path=/; Max-Age=31536000; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`;
  }, { immediate: true });
  if (address) window.history.replaceState(null, "", address);
  else if (new URLSearchParams(window.location.search).has("app")) window.history.replaceState(null, "", consoleBase);
  window.addEventListener("popstate", () => {
    if (useConsoleProjects().gate.value.kind !== "ready") window.location.reload();
  });
}
else {
  startConsoleProjects({
    base: hostBase,
    home: consoleBase,
    mode: "embedded",
    navigate: (url) => window.location.assign(url),
    pageOrigin: window.location.origin,
    storage: memoryProjectStorage(),
  });
}
const sectionsBase = consoleSectionsPath;
const capabilitiesBase = "/_vitehub/api/invocation-capabilities";

const router = createRouter({
  history: createWebHistory(consoleBase),
  routes: [
    consolePendingSectionRoute,
    { component: ConsoleLogs, name: "vitehub-console-logs", path: "/logs", meta: { consoleSection: "logs", title: "Logs · ViteHub Console" }, props: { logsBase: "/_vitehub/api/logs", sectionsBase } },
    { component: ConsoleEnv, name: "vitehub-console-env", path: "/env", meta: { consoleSection: "env", title: "Env · ViteHub Console" }, props: { agentsBase: "/_vitehub/api/agents", definitionsBase: "/_vitehub/api/definitions", kvBase: "/_vitehub/api/kv", envBase: "/_vitehub/api/env", searchBase: "/_vitehub/api/search", sectionsBase } },
    {
      component: ConsoleMcpClient,
      name: "vitehub-console-mcp",
      path: "/mcp",
      meta: { consoleSection: "mcp", title: "MCP · ViteHub Console" },
      props: { sectionsBase },
    },
    {
      component: ConsoleHome,
      name: "vitehub-console",
      path: "/",
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
      meta: { title: "ViteHub Console" },
    },
    {
      component: ConsoleAppSettings,
      name: "vitehub-console-app-settings",
      path: "/app-settings/:section(primitives|connection|danger)?",
      meta: { title: "Settings · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    },
    {
      component: ConsoleApp,
      name: "vitehub-console-agents",
      path: "/agents",
      meta: { consoleSection: "agents", title: "Agents · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        apiBase: "/_vitehub/api/invocations",
        capabilitiesBase,
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
        usageBase: "/_vitehub/api/usage",
      },
    },
    {
      component: ConsoleApp,
      name: "vitehub-console-agent",
      path: "/agents/:agent",
      meta: { consoleSection: "agents", title: "Agents · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        apiBase: "/_vitehub/api/invocations",
        capabilitiesBase,
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
        usageBase: "/_vitehub/api/usage",
      },
    },
    {
      component: ConsoleApp,
      name: "vitehub-console-invocation",
      path: "/agents/:agent/invocations/:invocation",
      meta: { consoleSection: "agents", title: "Agents · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        apiBase: "/_vitehub/api/invocations",
        capabilitiesBase,
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
        usageBase: "/_vitehub/api/usage",
      },
    },
    {
      component: ConsoleBlob,
      name: "vitehub-console-blob",
      path: "/blob",
      meta: { consoleSection: "blob", title: "Blob · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        blobBase: "/_vitehub/api/blob",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    },
    {
      component: ConsoleSkills,
      name: "vitehub-console-skills",
      path: "/skills",
      meta: { consoleSection: "skills", title: "Skills · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        skillsBase: "/_vitehub/api/skills",
        sectionsBase,
      },
    },
    {
      component: ConsoleChannels,
      name: "vitehub-console-channels",
      path: "/channels",
      meta: { consoleSection: "channels", title: "Channels · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        channelsBase: "/_vitehub/api/channels",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    },
    {
      component: ConsoleSite,
      name: "vitehub-console-site",
      path: "/site",
      meta: { consoleSection: "site", title: "Site access · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    },
    {
      component: ConsoleKv,
      name: "vitehub-console-kv",
      path: "/kv",
      meta: { consoleSection: "kv", title: "KV · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    },
    {
      component: ConsoleCache,
      name: "vitehub-console-cache",
      path: "/cache",
      meta: { consoleSection: "cache", title: "Cache · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    },
    {
      component: () => Promise.all([ConsoleApp(), import("../components/console-usage.vue")]).then(([app]) => app),
      name: "vitehub-console-usage",
      path: "/usage",
      meta: { consoleSection: "usage", title: "Usage · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        apiBase: "/_vitehub/api/invocations",
        capabilitiesBase,
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
        usageBase: "/_vitehub/api/usage",
      },
    },
    {
      component: ConsoleSetup,
      name: "vitehub-console-setup",
      path: "/setup",
      meta: { consoleSection: "setup", title: "Setup · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    },
    {
      component: ConsoleDatabase,
      name: "vitehub-console-databases-schema",
      path: consoleDatabasesSchemaPath,
      meta: { consoleSection: "databases", title: "Schema · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        databaseBase: "/_vitehub/api/database",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
        view: "schema",
      },
    },
    {
      component: ConsoleDatabase,
      name: "vitehub-console-databases",
      path: consoleDatabasesTablePath,
      meta: { consoleSection: "databases", title: "Databases · ViteHub Console" },
      props: {
        agentsBase: "/_vitehub/api/agents",
        databaseBase: "/_vitehub/api/database",
        definitionsBase: "/_vitehub/api/definitions",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        view: "data",
        sectionsBase,
      },
    },
  ],
});

const loadSections = createConsoleSectionLoader(sectionsBase);

const ConsoleAppPage = () => import("../components/console-app-page.vue");
const ConsoleDocuments = () => import("../components/console-documents.vue");

const contributedRoutes = new Map();
let contributedNavigationVersion = 0;

function addContributedRoutes(navigation) {
  const current = router.currentRoute.value;
  const refresh = current.matched.some(route => contributedRoutes.has(route.name));
  for (const remove of contributedRoutes.values()) remove();
  contributedRoutes.clear();
  contributedNavigationVersion++;
  const addRoute = (route) => contributedRoutes.set(route.name, router.addRoute({
    ...route,
    meta: { ...route.meta, contributedNavigationVersion },
  }));
  for (const section of navigation.sections) {
    const details = navigation.contributions[section];
    const name = consoleSectionRouteName(section);
    if (!details || router.hasRoute(name)) continue;
    if (details.view.kind === "auth-management") {
      addRoute({
        component: ConsoleAuth,
        name,
        path: "/auth/:page(overview|users|sessions|organizations|agents|activity)?",
        meta: { consoleSection: section, title: "Auth · ViteHub Console" },
        props: { sectionsBase },
      });
      continue;
    }
    const app = details.view.kind === "console-app";
    if (app || details.view.kind === "document-editor") {
      const props = {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        details,
        documentsBase: "/_vitehub/api/documents",
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      };
      for (const route of describeConsoleSectionRoutes(details)) {
        if (route.redirect) {
          addRoute({ name: route.name, path: route.path, redirect: route.redirect });
          continue;
        }
        const page = details.pages?.find(entry => app && !route.page ? entry.index : entry.id === route.page);
        addRoute({
          component: app ? ConsoleAppPage : ConsoleDocuments,
          name: route.name,
          path: route.path,
          meta: { consolePage: route.page, consoleSection: section, title: `${page ? `${page.label} · ` : ""}${details.label} · ViteHub Console` },
          props: app ? { section, entry: page?.id ?? section, title: page?.label ?? details.label, sectionsBase } : props,
        });
      }
      continue;
    }
    if (details.view.kind === "webhooks") {
      router.addRoute({
        component: ConsoleWebhooks,
        name,
        path: `/${section}`,
        meta: { consoleSection: section, title: `${details.label} · ViteHub Console` },
        props: { definitionsBase: "/_vitehub/api/definitions", details, sectionsBase },
      });
      continue;
    }
    if (details.view.kind === "operation-view") {
      addRoute({
        component: ConsoleOperationView,
        name,
        path: `/${section}`,
        meta: { consoleSection: section, title: `${details.label} · ViteHub Console` },
        props: { definitionsBase: "/_vitehub/api/definitions", details, sectionsBase },
      });
      continue;
    }
    addRoute({
      component: ConsoleDefinitions,
      name,
      path: `/${section}`,
      meta: { consoleSection: section, title: `${details.label} · ViteHub Console` },
      props: {
        agentsBase: "/_vitehub/api/agents",
        definitionsBase: "/_vitehub/api/definitions",
        details,
        ...(section === "rate-limits" ? { rateLimitBase: "/_vitehub/api/rate-limit" } : {}),
        ...(section === "schedules" ? { scheduleRunBase: "/_vitehub/api/schedule-run" } : {}),
        ...(section === "workflows" ? { workflowBase: "/_vitehub/api/workflow" } : {}),
        ...(details.view.kind === "workspace-browser" ? { workspaceFilesBase: "/_vitehub/api/workspace-files" } : {}),
        kvBase: "/_vitehub/api/kv",
        searchBase: "/_vitehub/api/search",
        sectionsBase,
      },
    });
  }
  if (refresh) {
    const next = router.resolve(current.fullPath);
    const pageRemoved = current.meta.consolePage && next.meta.consolePage !== current.meta.consolePage;
    void router.replace(next.matched.length && !pageRemoved
      ? { path: current.path, query: current.query, hash: current.hash, force: true }
      : { name: "vitehub-console", force: true });
  }
}
subscribeConsoleNavigation(sectionsBase, addContributedRoutes);
subscribeConsoleNavigation(sectionsBase, (navigation) => {
  if (isConsoleSectionRevoked(router.currentRoute.value.meta.consoleSection, navigation)) void router.replace({ name: "vitehub-console" });
});

const projects = useConsoleProjects();
const pageCodeHost = browserConsoleChunkHost(window, path => void router.push(path).catch(() => undefined), (path) => {
  if (!account) return router.resolve(path).href;
  const project = projects.current.value;
  if (project && projects.gate.value.kind === "ready") return consoleProjectChunkHref(projects.home, project, path);
});
const cancelChunkRecovery = installConsoleRouterChunkRecovery(router, pageCodeHost);
watch(() => projects.current.value?.id, cancelChunkRecovery, { flush: "sync" });
watch(() => projects.gate.value.kind, (_kind, previous) => {
  if (previous === "ready") cancelChunkRecovery();
}, { flush: "sync" });

router.beforeEach(to => consoleEmbedAllows(to.path));
router.beforeEach(async (to) => {
  await consoleProjectReady();
  return resolveConsoleSectionDeepLink(router, to, async () => {
    const navigation = await loadConsoleNavigation(sectionsBase);
    if (navigation) addContributedRoutes(navigation);
  });
});

router.afterEach((to, _from, failure) => {
  document.title = String(to.meta.title ?? "ViteHub Console");
  const section = to.meta.consoleSection;
  if (failure || !isConsoleSectionId(section)) return;
  void loadSections().then((installed) => {
    if (
      installed &&
      isConsoleSectionRevoked(section, { sections: installed }) &&
      router.currentRoute.value.fullPath === to.fullPath
    ) {
      void router.replace({ name: "vitehub-console" });
    }
  });
});
addConsoleIcons();
deferLucideIcons();
const deferSignInMotion = account && projects.gate.value.kind === "account";
const app = createApp(App, { sectionsBase })
  .provide(consoleAppearanceKey, appearance)
  .provide(consoleAccountViewsKey, accountViews)
  .use(router)
  .use(createViteHubUIWithDeferredMotion({ iconComponent: ConsoleIcon, icons: { external: "i-lucide-arrow-up-right" }, motion: !deferSignInMotion }));
if (deferSignInMotion) {
  let stopped = false;
  let uninstall;
  const stopMotionWatch = watch(() => projects.gate.value.kind, (kind) => {
    if (kind === "account") return;
    stopMotionWatch();
    void import("@vite-hub/ui/motion").then(({ installMotion }) => {
      if (stopped) return;
      uninstall = installMotion();
    });
  });
  app.onUnmount(() => {
    stopped = true;
    stopMotionWatch();
    uninstall?.();
  });
}
if (document.modelContext?.registerTool && !isConsoleEmbed()) {
  watch(() => projects.gate.value.kind === "ready" ? projects.current.value?.id ?? "" : undefined, (project, _previous, onCleanup) => {
    if (project === undefined) return;
    const tools = new AbortController();
    onCleanup(() => tools.abort());
    void import("./web-mcp").then(({ registerConsoleWebMcp }) => registerConsoleWebMcp(document.modelContext, tools.signal)).catch(() => undefined);
  }, { immediate: true });
}
if (openedAtOnce) await Promise.race([router.isReady().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 1_000))]);
app.mount("#app");
if (account && !isConsoleEmbed()) void loadConsolePageTools(consoleBase, { search: window.location.search, cookie: document.cookie });

if (window.parent !== window) {
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented) window.parent.postMessage({ type: "vitehub:minimize" }, location.origin);
  });
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    const data = event.data;
    if (data?.type === "vitehub:navigate" && typeof data.path === "string" && data.path.startsWith("/") && !data.path.startsWith("//") && !data.path.includes("\\")) void router.push(data.path);
  });
  router.afterEach((to, _from, failure) => {
    if (!failure) window.parent.postMessage({ type: "vitehub:route", path: to.fullPath }, location.origin);
  });
  void router.isReady().then(() => window.parent.postMessage({ type: "vitehub:ready" }, location.origin));
}
