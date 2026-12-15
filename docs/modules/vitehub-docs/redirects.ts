import { diagnosticDirectory, diagnosticPath } from "../diagnostics/pages.ts";

const movedServerPrimitives = [
  "auth",
  "blob",
  "browser",
  "channels",
  "connections",
  "content",
  "database",
  "email",
  "env",
  "kv",
  "queue",
  "rate-limit",
  "sandbox",
  "schedule",
  "shell",
  "source",
  "workspace",
  "realtime",
];

const primitiveCapabilities = {
  "blob": "blob",
  "browser": "browser",
  "channel-delivery": "channels",
  "db": "database",
  "email": "email",
  "kv": "kv",
  "rate-limit": "rate-limit",
  "sandbox": "sandbox",
  "schedule": "schedule",
  "workspace-shell": "workspace",
} satisfies Record<string, string>;

const startGroups = {
  "ai-resources": ["agent-instructions-skills", "markdown-pages", "mcp-server"],
  "concepts": [
    "auth-users-and-agent-invokers",
    "definitions-and-discovery",
    "runtime-context",
    "runtime-helpers-and-stable-imports",
    "runtime-policy-approvals-and-traces",
    "vite-integrations-and-provider-output",
    "workspace-and-sources",
  ],
} satisfies Record<string, string[]>;

const agentCapabilities = {
  "access": "access",
  "chat": "chat",
  "chat-summary": "official",
  "chat-title": "title",
  "cost": "budget",
  "custom-capabilities": "custom",
  "diagnostics": "diagnostics",
  "fetch": "fetch",
  "git": "git",
  "gmail": "gmail",
  "input-commands": "input-commands",
  "llm-gate": "official",
  "llm-route": "official",
  "mcp": "mcp",
  "memory": "memory",
  "official-capabilities": "official",
  "openapi": "openapi",
  "otlp": "otlp",
  "papercuts": "papercuts",
  "progress-summary": "progress-summary",
  "repository-host": "forge",
  "skills": "skills",
  "title": "title",
  "transcribe": "transcribe",
  "usage": "usage",
  "usage-telemetry": "usage",
  "web-search": "web-search",
} satisfies Record<string, string>;

const movedLearningPages = new Map(Object.entries({
  "/docs/agents/devtools": "/docs/console/agents",
  "/docs/ai-resources/mcp-docs-server": "/docs/console/mcp",
  "/docs/capabilities/observability": "/docs/agents/observability",
  "/docs/concepts/auth-user-vs-agent-invoker": "/docs/agents/invokers",
  "/docs/concepts/channel-vs-agent-invocation": "/docs/channels/agent-channels",
  "/docs/concepts/how-vitehub-fits-together": "/docs/getting-started/how-vitehub-works",
  "/docs/concepts/server-primitives-vs-capabilities": "/docs/getting-started/how-vitehub-works",
  "/docs/concepts/workspace-vs-source": "/docs/workspace/concepts",
  "/docs/development/agent-evals": "/docs/agents/evals",
  "/docs/getting-started/migration": "/docs/compare/nuxthub",
  "/docs/nuxt/cache/quickstart": "/docs/guides/cache-server-results",
  "/docs/nuxt/database/platform-notes": "/docs/database/hosts",
  "/docs/nuxt/database/runtime-api": "/docs/database/server-api",
  "/docs/nuxt/email": "/docs/email",
  "/docs/nuxt/kv": "/docs/kv",
  "/docs/ui/code-views": "/docs/ui/code-view",
  "/docs/ui/invocations-and-traces": "/docs/ui/trace",
  "/docs/ui/playground-render": "/docs/ui/workspace",
  "/docs/ui/built-for-vue": "/docs/getting-started/built-for-vue",
  "/docs/frameworks-hosts/migrate-from-nuxthub": "/docs/compare/nuxthub",
  "/docs/frameworks-hosts/nitro-unjs": "/docs/frameworks/nitro",
  "/docs/frameworks-hosts/nuxt": "/docs/frameworks/nuxt",
  "/docs/frameworks-hosts/nuxt-server-auto-imports": "/docs/frameworks/nuxt-server-auto-imports",
  "/docs/getting-started/migrate-from-nuxthub": "/docs/compare/nuxthub",
  "/docs/getting-started/concepts/workspace-and-sources": "/docs/workspace/concepts",
  "/docs/getting-started/concepts/auth-users-and-agent-invokers": "/docs/agents/invokers",
  "/docs/getting-started/concepts/runtime-policy-approvals-and-traces": "/docs/agents/runtime-policy",
  "/docs/getting-started/concepts/runtime-context": "/docs/reference/context",
  "/docs/getting-started/concepts/runtime-helpers-and-stable-imports": "/docs/reference/helpers",
  "/docs/getting-started/concepts/definitions-and-discovery": "/docs/development/definition-discovery",
  "/docs/getting-started/concepts/vite-integrations-and-provider-output": "/docs/development/integrations-and-output",
  "/docs/getting-started/ai-resources/mcp-server": "/docs/console/mcp",
  "/docs/getting-started/ai-resources/agent-instructions-skills": "/docs/getting-started/coding-agents",
  "/docs/getting-started/concepts": "/docs/getting-started/how-vitehub-works",
  "/docs/getting-started/ai-resources": "/docs/getting-started/coding-agents",
  "/docs/getting-started/ai-resources/markdown-pages": "/docs/getting-started/markdown-pages",
}));

const movedDiagnostics = {
  gateways: { from: "agents", codes: Array.from({ length: 12 }, (_, index) => `gateways_r${String(index + 1).padStart(4, "0")}`) },
  forge: {
    from: "agents",
    codes: [
      "forge_app_not_installed",
      "forge_request_failed",
      "forge_missing_env",
      "forge_invalid_env",
      "forge_missing_installation",
      "forge_not_app",
      "forge_r0001",
      "forge_r0002",
      "forge_r0003",
      "forge_r0004",
      "forge_r0005",
      "forge_r0006",
      "forge_r0007",
      "forge_r0009",
    ],
  },
  mcp: { from: "development", codes: ["mcp_b0001", "mcp_b0002"] },
  choices: { from: "decisions", codes: ["decisions_cli_arguments_invalid", "decisions_cli_choices_not_found", "decisions_r0001", "decisions_r0002", "decisions_r0003", "decisions_r0004", "decisions_r0005", "decisions_r0006"] },
  cli: { from: "development", codes: "cli_console_login_failed cli_console_signed_out cli_env_file_exists cli_env_file_not_ignored cli_env_pull_failed cli_host_response_invalid cli_r0001 cli_r0002 cli_r0003 cli_r0004 cli_r0005 cli_setup_failed setup_config_manual setup_config_not_literal setup_deploy_build_failed setup_deploy_check_failed setup_deploy_checkout_conflict setup_deploy_checkout_module_failed setup_deploy_command_rejected setup_deploy_credentials_missing setup_deploy_env_missing setup_deploy_env_not_linked setup_deploy_env_stage_unsafe setup_deploy_failed setup_deploy_host_mismatch setup_deploy_host_unsupported setup_deploy_org_required setup_deploy_output_missing setup_deploy_preview_unsupported setup_deploy_provision_needs_build setup_deploy_provision_unchecked setup_deploy_push_failed setup_deploy_temporary_unsupported setup_deployments_account_required setup_deployments_credentials_missing setup_deployments_not_linked setup_deployments_project_id_required setup_env_decrypt_failed setup_env_file_not_ignored setup_env_file_tracked setup_env_git_failed setup_env_keys_tracked setup_env_name_unknown setup_env_private_key_missing setup_env_stage_unsupported setup_env_value_unsupported setup_feature_implied setup_feature_in_use setup_feature_required setup_feature_unsupported setup_file_exists setup_github_repository_required setup_github_request_failed setup_init_dir_not_empty setup_init_framework_mismatch setup_init_host_migration setup_init_nuxt_version setup_input_needed setup_install_failed setup_link_account_required setup_link_credentials_missing setup_link_host_required setup_link_host_unsupported setup_link_name_required setup_link_project_not_found setup_not_a_project setup_plan_unknown setup_server_dir_manual setup_stale_plan setup_uninstall_failed".split(" ") },
  bundle: { from: "development", codes: ["bundle_host_size_limit", "bundle_startup_unused"] },
  "markdown-template": { from: "agents", codes: "markdown_template_b0001 markdown_template_b0002 markdown_template_r0002 markdown_template_r0011 markdown_template_r0012 markdown_template_r0013 markdown_template_r0014 markdown_template_r0015 markdown_template_r0017 markdown_template_r0018 markdown_template_r0020 markdown_template_r0021 markdown_template_r0022 markdown_template_r0023 markdown_template_r0024 markdown_template_r0025 markdown_template_r0026 markdown_template_r0027 markdown_template_r0029 markdown_template_r0030 markdown_template_r0031 markdown_template_r0032 markdown_template_r0033".split(" ") },
  presets: { from: "agents", codes: "presets_auto_merge_head_unconfirmed presets_auto_merge_ref_changed presets_auto_merge_unconfirmed presets_babysitter_admission_check_invalid presets_babysitter_agent_invalid presets_babysitter_base_commit_unreadable presets_babysitter_direct_merge_claim_lost presets_babysitter_driver_unsupported presets_babysitter_env_missing presets_babysitter_external_state_missing presets_babysitter_github_cursor_invalid presets_babysitter_github_head_missing presets_babysitter_github_list_missing presets_babysitter_github_query_failed presets_babysitter_host_executable_unavailable presets_babysitter_ignore_authors_invalid presets_babysitter_inbox_storage_missing presets_babysitter_install_command_failed presets_babysitter_lifecycle_labels_conflict presets_babysitter_main_repair_needs_prefix presets_babysitter_merge_queue_query_failed presets_babysitter_minor_rounds_need_budget presets_babysitter_no_findings_prefix_empty presets_babysitter_option_invalid presets_babysitter_placement_capacity presets_babysitter_prompt_too_large presets_babysitter_repositories_invalid presets_babysitter_stack_repair_needs_direct_merge presets_babysitter_status_invalid presets_babysitter_tool_field_invalid presets_babysitter_tool_field_missing presets_babysitter_tool_paths_missing presets_babysitter_tool_run_id_missing presets_babysitter_tool_update_empty presets_babysitter_wake_repository_unknown presets_check_log_selection_invalid presets_check_log_start_past_end presets_checkout_cleanup_failed presets_checks_read_incomplete presets_comment_mention_forbidden presets_corepack_missing presets_daily_push_budget_spent presets_dependencies_not_current presets_dependency_checks_incomplete presets_dependency_git_host_local presets_dependency_git_unsupported presets_dependency_host_untrusted presets_dependency_input_symlink presets_dependency_inputs_changed presets_dependency_patch_missing presets_dependency_patch_not_file presets_dependency_patch_path_invalid presets_dependency_patches_invalid presets_dependency_path_host_local presets_dependency_path_outside presets_dependency_protocol_unsupported presets_dependency_refresh_limit presets_dependency_symlink_outside presets_dependency_url_invalid presets_feedback_changed presets_feedback_not_found presets_feedback_offset_invalid presets_feedback_version_missing presets_github_app_credentials_incomplete presets_github_app_number_invalid presets_github_app_owner_missing presets_github_app_request_failed presets_github_app_response_invalid presets_github_app_token_failed presets_github_app_token_missing presets_github_auth_missing presets_github_dependency_conflict presets_github_graphql_failed presets_github_host_app_owner_missing presets_github_install_failed presets_github_pagination_invalid presets_github_query_failed presets_github_repository_invalid presets_github_response_invalid presets_install_output_changed presets_labeller_action_flag_invalid presets_labeller_action_invalid presets_labeller_action_label_undeclared presets_labeller_actions_invalid presets_labeller_body_limit_invalid presets_labeller_cleanup_agent_invalid presets_labeller_cleanup_invalid presets_labeller_cleanup_label_name_invalid presets_labeller_cleanup_label_undeclared presets_labeller_cleanup_older_than_invalid presets_labeller_label_count_invalid presets_labeller_label_name_invalid presets_labeller_label_settings_invalid presets_labeller_labels_invalid presets_labeller_min_confidence_invalid presets_labeller_option_not_boolean presets_labeller_pattern_invalid presets_labeller_regex_escape_invalid presets_labeller_regex_flags_invalid presets_labeller_regex_invalid presets_labeller_regex_syntax_unsupported presets_labeller_rule_header_invalid presets_labeller_rule_invalid presets_labeller_rule_label_missing presets_labeller_rule_label_undeclared presets_labeller_rule_nesting_too_deep presets_labeller_rules_invalid presets_linked_bin_changed presets_linked_bin_git_metadata presets_linked_bin_invalid presets_linked_bin_not_file presets_linked_bin_outside presets_local_dependency_contents_invalid presets_lockfile_missing presets_mention_body_mention presets_mention_login_not_allowed presets_merge_bypass_checks_invalid presets_merge_draft_authors_invalid presets_npm_config_unsupported presets_npm_version_unsupported presets_npm_workspace_link_invalid presets_operation_base_changed presets_operation_base_missing presets_operation_filter_mismatch presets_operation_head_changed presets_operation_pull_request_closed presets_operation_unavailable presets_package_manager_unsupported presets_pnpm_config_unsupported presets_pull_request_body_changed presets_pull_request_body_mention presets_pull_request_head_changed presets_pull_request_head_ref_invalid presets_pull_request_head_ref_missing presets_pull_request_head_sha_invalid presets_pull_request_input_empty presets_pull_request_push_target_missing presets_pull_request_update_empty presets_push_target_head_invalid presets_push_target_invalid presets_repair_base_reverted presets_repair_conflicts_unresolved presets_repair_index_changed presets_repair_input_missing presets_repair_merge_changed presets_repair_path_directory presets_repair_path_invalid presets_repair_staged_changes presets_review_comment_missing presets_review_cursor_invalid presets_review_mention_forbidden presets_review_outcome_invalid presets_review_reason_required presets_review_severe_declined presets_review_thread_not_found presets_sandbox_bundle_missing presets_sandbox_commit_export_failed presets_sandbox_commit_missing presets_sandbox_head_changed presets_sandbox_repair_destination_changed presets_sandbox_repair_destination_outside presets_sandbox_repair_file_missing presets_sandbox_repair_parent_invalid presets_sandbox_repair_path_directory presets_sandbox_repair_path_invalid presets_sandbox_sync_failed presets_workflow_run_base_mismatch presets_workflow_run_head_mismatch presets_workflow_run_id_invalid presets_workspace_git_invalid presets_workspace_overlaps_checkout presets_yarn_lockfile_invalid presets_yarn_output_invalid presets_yarn_patch_selector_invalid".split(" ") },
  workflow: { from: "workflows", codes: "workflow_agent_not_discovered workflow_b0002 workflow_b0003 workflow_c0001 workflow_c0002 workflow_c0003 workflow_c0004 workflow_c0005 workflow_c0006 workflow_c0007 workflow_c0008 workflow_c0009 workflow_c0012 workflow_c0013 workflow_c0014 workflow_c0015 workflow_c0017 workflow_c0020 workflow_concurrency_binding_missing workflow_concurrency_invalid workflow_concurrency_vercel_unsupported workflow_contribution_invalid workflow_definition_duplicate workflow_definition_not_found workflow_disabled workflow_event_invalid workflow_event_not_waiting workflow_list_options_invalid workflow_openworkflow_database_url_ignored workflow_openworkflow_database_url_missing workflow_openworkflow_setup_connection_unavailable workflow_openworkflow_setup_lock_timeout workflow_operation_failed workflow_payload_invalid workflow_payload_json_invalid workflow_provider_operation_failed workflow_r0001 workflow_r0003 workflow_r0004 workflow_r0005 workflow_r0006 workflow_r0008 workflow_r0011 workflow_r0015 workflow_r0017 workflow_r0018 workflow_r0019 workflow_r0020 workflow_r0021 workflow_r0022 workflow_r0023 workflow_r0024 workflow_r0025 workflow_r0026 workflow_r0027 workflow_r0028 workflow_r0029 workflow_r0030 workflow_r0036 workflow_registry_missing workflow_run_ambiguous workflow_run_id_invalid workflow_run_not_found workflow_run_unknown workflow_runs_unavailable workflow_sleep_duration_invalid workflow_step_files_removed workflow_step_invalid workflow_step_options_invalid workflow_step_options_not_static workflow_step_timeout workflow_vercel_run_unsupported".split(" ") },
} satisfies Record<string, { from: string, codes: string[] }>;

const movedPrimitiveGuideRedirects = {
  "/docs/guides/better-auth-cloudflare": "/docs/auth/cloudflare",
  "/docs/guides/claude-agent-sdk": "/docs/agents/claude-agent-sdk",
  "/docs/guides/cloudflare-browser": "/docs/browser/cloudflare-browser",
  "/docs/guides/cloudflare-d1": "/docs/database/cloudflare-d1",
  "/docs/guides/cloudflare-queues": "/docs/queue/cloudflare-queues",
  "/docs/guides/cloudflare-r2": "/docs/blob/cloudflare-r2",
  "/docs/guides/codex-sdk": "/docs/agents/codex-sdk",
  "/docs/guides/durable-execution": "/docs/workflow/durable-execution",
  "/docs/guides/neon-postgres": "/docs/database/neon-postgres",
  "/docs/guides/rate-limiting-algorithms": "/docs/rate-limit/algorithms",
  "/docs/guides/resend": "/docs/email/resend",
  "/docs/guides/sandbox-providers": "/docs/sandbox/providers",
  "/docs/guides/turso": "/docs/database/turso",
  "/docs/guides/upstash-redis": "/docs/kv/upstash-redis",
  "/docs/guides/vercel-blob": "/docs/blob/vercel-blob",
  "/docs/guides/vercel-cron-jobs": "/docs/schedule/vercel-cron-jobs",
  "/docs/guides/vercel-queues": "/docs/queue/vercel-queues",
};

const movedRuntimeDiagnosticCodes = [
  "runtime_body_limit_invalid",
  "runtime_body_too_large",
  "runtime_console_path_invalid",
  "runtime_console_project_url_invalid",
  "runtime_console_url_invalid",
  "runtime_delay_invalid",
  "runtime_duration_invalid",
  "runtime_event_listener_name_invalid",
  "runtime_event_loop_warning_invalid",
  "runtime_execution_budget_amount_invalid",
  "runtime_execution_budget_exceeded",
  "runtime_execution_budget_limit_invalid",
  "runtime_fetch_blocked",
  "runtime_fetch_integrity_unsupported",
  "runtime_fetch_redirect_refused",
  "runtime_fetch_too_many_redirects",
  "runtime_hidden_error",
  "runtime_host_binding_not_found",
  "runtime_host_bindings_unavailable",
  "runtime_lease_failed",
  "runtime_lease_invalid_ttl",
  "runtime_public_url_invalid",
  "runtime_r0001",
  "runtime_r0002",
  "runtime_r0003",
  "runtime_r0004",
  "runtime_r0005",
  "runtime_r0006",
  "runtime_r0007",
  "runtime_r0009",
  "runtime_r0010",
  "runtime_r0011",
  "runtime_r0015",
  "runtime_r0016",
  "runtime_r0017",
  "runtime_r0018",
  "runtime_retries_invalid",
  "runtime_serialized_response_invalid",
];

const movedAgentChannelPages = {
  "/docs/agents/channels": "/docs/channels/agent-channels",
  "/docs/agents/channel-attachments-forms": "/docs/channels/attachments-and-forms",
  "/docs/agents/channel-conversations": "/docs/channels/conversations",
  "/docs/agents/channel-hooks": "/docs/channels/hooks",
  "/docs/agents/channel-messages": "/docs/channels/messages",
  "/docs/agents/channel-replay": "/docs/channels/replay",
  "/docs/agents/channel-webhooks": "/docs/channels/webhooks",
};

const movedAgentGuidePages = {
  "/docs/agents/agent-presets": "/docs/presets/inheritance",
  "/docs/agents/ui": "/docs/ui/agent-ui",
  "/docs/agents/web-chat": "/docs/ui/web-chat",
};

const movedHostPages = Object.fromEntries(
  ["", "/cloudflare", "/deno", "/netlify", "/node-instances", "/node-self-hosted", "/production", "/redirects", "/sitemap", "/support-matrix", "/vercel"]
    .map(page => [`/docs/frameworks-hosts${page}`, `/docs/hosts${page}`]),
);

const movedRuntimePages = {
  "/docs/runtime": "/docs/reference/runtime",
  "/docs/reference/runtime-context": "/docs/reference/context",
  "/docs/runtime/context": "/docs/reference/context",
  "/docs/runtime/diagnostics": `/${diagnosticDirectory("runtime")}`,
  "/docs/runtime/errors": "/docs/reference/errors-diagnostics",
  "/docs/reference/runtime-events": "/docs/reference/events",
  "/docs/runtime/events": "/docs/reference/events",
  "/docs/runtime/grammar": "/docs/reference/grammar",
  "/docs/reference/runtime-helpers": "/docs/reference/helpers",
  "/docs/runtime/helpers": "/docs/reference/helpers",
  "/docs/runtime/hosts": "/docs/reference/hosts",
  "/docs/runtime/public-fetch": "/docs/reference/public-fetch",
  "/docs/runtime/server-api": "/docs/reference/runtime-server-api",
  ...Object.fromEntries(["development", "runtime"].flatMap(section => movedRuntimeDiagnosticCodes.map(code => [`/docs/${section}/diagnostics/${code}`, diagnosticPath("runtime", code)]))),
};

export const docsPageRedirects = {
  "/blog/agents": "/docs/getting-started/first-agent",
  "/blog/build-ai-chatbot": "/docs/agents/build-a-chat-app",
  "/blog/introducing-vitehub": "/docs/getting-started",
  "/blog/server-primitives-any-host": "/docs/getting-started/server-primitives",
  "/blog/server-primitives": "/docs/getting-started/server-primitives",
  "/docs/agents/capabilities/chat-summary": "/docs/agents/capabilities/official",
  "/docs/agents/capabilities/code-host": "/docs/agents/capabilities/forge",
  "/docs/agents/capabilities/llm-gate": "/docs/agents/capabilities/official",
  "/docs/agents/capabilities/llm-route": "/docs/agents/capabilities/official",
  ...movedAgentChannelPages,
  ...movedAgentGuidePages,
  "/docs/agents/code-host-channels": "/docs/agents/forge-channels",
  "/docs/agents/actors": "/docs/agents/trusted-invokers",
  "/docs/agents/ai-gateways": "/docs/gateways",
  "/docs/agents/evlog": "/docs/agents/observability",
  "/docs/guides/forge": "/docs/forge/server-api",
  ...movedPrimitiveGuideRedirects,
  "/docs/ai-resources": "/docs/getting-started/coding-agents",
  "/docs/concepts": "/docs/getting-started/how-vitehub-works",
  "/docs/capabilities": "/docs/agents/capabilities",
  "/docs/content/cms-preset": "/docs/cms",
  "/docs/concepts/agent-invocations": "/docs/agents/invocations",
  "/docs/concepts/bash": "/docs/workspace/agent-capability",
  "/docs/concepts/capabilities-api": "/docs/agents/capabilities",
  "/docs/concepts/channels-api": "/docs/channels/agent-channels",
  "/docs/concepts/server-primitives-for-any-host": "/docs/getting-started/server-primitives",
  "/docs/console/migrate": "/docs/console/access",
  "/docs/console/usage": "/docs/console/agents",
  "/docs/development/console": "/docs/console",
  "/docs/development/mcp": "/docs/console/mcp",
  "/docs/development/operations": "/docs/console/operations",
  "/docs/development/skills": "/docs/console/skills",
  "/docs/development/app-mcp": "/docs/mcp",
  "/docs/development/cli": "/docs/cli",
  ...movedRuntimePages,
  "/docs/reference/markdown-template-tutorial": "/docs/markdown-template/get-started",
  "/docs/reference/markdown-templates": "/docs/markdown-template",
  "/docs/agents/presets": "/docs/presets",
  "/docs/agents/babysitter": "/docs/presets/babysitter",
  "/docs/agents/labeller": "/docs/presets/labeller",
  "/docs/agents/workspace-preset": "/docs/presets/workspace",
  "/docs/development/diagnostics/cli_r0006": "/docs/cli/troubleshooting",
  "/docs/reference/channels": "/docs/channels",
  "/docs/reference/realtime": "/docs/realtime",
  "/docs/server-primitives": "/docs/getting-started/server-primitives",
  "/docs/agents/box-tutorial": "/docs/agents/sandbox-tutorial",
  "/docs/agents/boxes": "/docs/agents/sandboxes",
  "/docs/reference/github-inbox-waits": "/docs/presets/babysitter",
  "/docs/schedule/agent-capability": "/docs/schedule",

  "/docs/server-primitives/env-bridge": "/docs/env/bridge",
  "/docs/server-primitives/workflows": "/docs/workflow",
  "/docs/workflows/concepts": "/docs/workflow",
  "/docs/ui/chat-prompt": "/docs/ui/prompt-input",
  "/docs/ui/session": "/docs/ui/chat-session",
  ...Object.fromEntries(["capability-inspector", "invocation", "invocation-inspector", "invocation-list", "timeline", "blocks/invocation-dashboard"].map(page => [`/docs/ui/${page}`, "/docs/console/agents"])),
  ...Object.fromEntries(movedServerPrimitives.map(id => [`/docs/server-primitives/${id}`, `/docs/${id}`])),
  ...Object.fromEntries(Object.entries(primitiveCapabilities).map(([id, section]) => [`/docs/capabilities/${id}`, id === "schedule" ? "/docs/schedule" : `/docs/${section}/agent-capability`])),
  ...Object.fromEntries(Object.entries(agentCapabilities).map(([id, page]) => [`/docs/capabilities/${id}`, `/docs/agents/capabilities/${page}`])),
  ...Object.fromEntries(Object.entries(startGroups).flatMap(([dir, pages]) => pages.map(page => [`/docs/${dir}/${page}`, movedLearningPages.get(`/docs/getting-started/${dir}/${page}`) || `/docs/getting-started/${dir}/${page}`]))),
  ...Object.fromEntries(movedLearningPages),
  ...Object.fromEntries(["", "/get-started", "/concepts", "/client", "/recipes", "/server-api", "/limits-and-errors", "/diagnostics"].map(page => [`/docs/decisions${page}`, `/docs/choices${page}`])),
  ...Object.fromEntries(["", "/get-started", "/configure", "/server-api", "/steps", "/sleep-and-events", "/durable-execution", "/hosts", "/limits-and-errors", "/diagnostics"].map(page => [`/docs/workflows${page}`, `/docs/workflow${page}`])),
  ...movedHostPages,
  ...Object.fromEntries(Object.entries(movedDiagnostics).flatMap(([section, { from, codes }]) => codes.map(code => [`/docs/${from}/diagnostics/${code}`, `/docs/${section}/diagnostics/${code}`]))),
} satisfies Record<string, string>;

export { docsLegacyFragmentRedirects } from "./legacy-fragments.ts";

const removedPrimitiveLandings = [
  "agents",
  "auth",
  "blob",
  "browser",
  "channels",
  "choices",
  "comments",
  "connections",
  "content",
  "database",
  "email",
  "env",
  "forms",
  "i18n",
  "kv",
  "logs",
  "queue",
  "rate-limit",
  "realtime",
  "sandbox",
  "schedule",
  "shell",
  "source",
  "webhooks",
  "workspace",
];

function rawMarkdownPath(path: string) {
  return `/raw${path}.md`;
}

export const workerRawMarkdownRedirects = new Map(
  Object.entries(docsPageRedirects).map(([from, to]) => [rawMarkdownPath(from), rawMarkdownPath(to)]),
);

export const workerMarkdownTwinRedirects = new Map(
  Object.entries(docsPageRedirects)
    .filter(([from]) => movedLearningPages.has(from) || from.startsWith("/docs/capabilities/"))
    .map(([from, to]) => [`${from}.md`, rawMarkdownPath(to)]),
);

export function createDocsRedirectRouteRules(redirects: Record<string, string> = docsPageRedirects) {
  const routeRules: Record<string, { redirect: { status: 301, to: string } }> = {};

  for (const [from, to] of Object.entries(redirects)) {
    routeRules[from] = { redirect: { status: 301, to } };
    if (Object.hasOwn(movedAgentGuidePages, from)) {
      routeRules[`${from}.md`] = { redirect: { status: 301, to: rawMarkdownPath(to) } };
    }
    if (Object.hasOwn(movedAgentChannelPages, from) || Object.hasOwn(movedHostPages, from)) {
      routeRules[`${from}.md`] = { redirect: { status: 301, to: rawMarkdownPath(to) } };
    }
    if (Object.hasOwn(movedRuntimePages, from)) {
      routeRules[`${from}.md`] = { redirect: { status: 301, to: rawMarkdownPath(to) } };
    }
    if (Object.hasOwn(movedPrimitiveGuideRedirects, from) || to === "/docs/workflow" || to.startsWith("/docs/workflow/")) {
      routeRules[`${from}.md`] = { redirect: { status: 301, to: rawMarkdownPath(to) } };
    }
  }

  for (const [from, to] of Object.entries({
    ...Object.fromEntries(removedPrimitiveLandings.map(section => [`/${section}`, `/docs/${section}`] as const)),
    "/databases": "/docs/database",
    "/rate-limits": "/docs/rate-limit",
    "/workflows": "/docs/workflow",
  })) {
    routeRules[from] = { redirect: { status: 301, to } };
    routeRules[`${from}.md`] = { redirect: { status: 301, to: rawMarkdownPath(to) } };
  }

  for (const [from, to] of Object.entries({
    "/cms.md": "/raw/docs/cms.md",
    "/blog": "/learn",
    "/guides": "/learn",
    "/learn/decisions": "/learn/choices",
  })) {
    routeRules[from] = { redirect: { status: 301, to } };
  }

  return routeRules;
}
