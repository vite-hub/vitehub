import type { DemoSpec } from "./types";
import type { LandingDemoName } from "./runtime";
import agents from "./specs/agents";
import analytics from "./specs/analytics";
import auth from "./specs/auth";
import blob from "./specs/blob";
import browser from "./specs/browser";
import channels from "./specs/channels";
import choices from "./specs/choices";
import cms from "./specs/cms";
import comments from "./specs/comments";
import compress from "./specs/compress";
import connections from "./specs/connections";
import content from "./specs/content";
import daemon from "./specs/daemon";
import database from "./specs/database";
import device from "./specs/device";
import docsSite from "./specs/docs-site";
import email from "./specs/email";
import env from "./specs/env";
import forge from "./specs/forge";
import flags from "./specs/flags";
import forms from "./specs/forms";
import gateways from "./specs/gateways";
import i18n from "./specs/i18n";
import kv from "./specs/kv";
import logs from "./specs/logs";
import mcp from "./specs/mcp";
import payments from "./specs/payments";
import webPush from "./specs/web-push";
import queue from "./specs/queue";
import quotas from "./specs/quotas";
import rateLimit from "./specs/rate-limit";
import realtime from "./specs/realtime";
import sandbox from "./specs/sandbox";
import schedule from "./specs/schedule";
import search from "./specs/search";
import shell from "./specs/shell";
import source from "./specs/source";
import sync from "./specs/sync";
import webhooks from "./specs/webhooks";
import workflow from "./specs/workflow";
import workspace from "./specs/workspace";

export * from "./runtime";

export const landingDemos = {
  agents,
  analytics,
  auth,
  blob,
  browser,
  channels,
  choices,
  cms,
  comments,
  compress,
  connections,
  content,
  daemon,
  database,
  device,
  "docs-site": docsSite,
  email,
  env,
  forge,
  flags,
  forms,
  gateways,
  i18n,
  kv,
  logs,
  mcp,
  payments,
  "web-push": webPush,
  queue,
  quotas,
  "rate-limit": rateLimit,
  realtime,
  sandbox,
  schedule,
  search,
  shell,
  source,
  sync,
  webhooks,
  workflow,
  workspace,
} satisfies Record<LandingDemoName, DemoSpec>;
