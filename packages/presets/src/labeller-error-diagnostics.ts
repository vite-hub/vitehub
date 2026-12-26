/**
 * Diagnostic catalog for the Gmail Labeller preset.
 * Kept separate from `error-diagnostics.ts` so `labeller.ts` does not pull Babysitter, GitHub, and Workspace
 * diagnostic entries into its runtime bundle; `presetsErrorDiagnostics` spreads `labellerErrorDiagnosticCodes`
 * so the combined package catalog stays complete.
 */
import { defineErrors } from "@vite-hub/runtime"

export const labellerErrorDiagnosticCodes = {
  // Labeller errors. The options of an Agent that extends labeller, or the Agent passed to cleanupLabeller(), caused them.
  PRESETS_LABELLER_ACTIONS_INVALID: {
    why: "[vitehub] Labeller actions must be an object.",
    fix: "Set the Labeller actions option to an object keyed by declared label names, such as { Receipts: { archive: true } }, or leave it out.",
  },
  PRESETS_LABELLER_ACTION_FLAG_INVALID: {
    why: ({ name, key }: { name: string, key: string }) => `[vitehub] Labeller ${name} ${key} must be a boolean.`,
    fix: "Set archive, read, star, and trash to true or false in the rule or action that the message names, or leave them out.",
  },
  PRESETS_LABELLER_ACTION_INVALID: {
    why: ({ label }: { label: string }) => `[vitehub] Labeller action "${label}" must be an object.`,
    fix: "Set the action that the message names to an object, such as { archive: true, read: true }.",
  },
  PRESETS_LABELLER_ACTION_LABEL_UNDECLARED: {
    why: ({ label }: { label: string }) => `[vitehub] Labeller action "${label}" refers to an undeclared label.`,
    fix: "Add the label that the message names to the Labeller labels option, or remove its entry from actions.",
  },
  PRESETS_LABELLER_BODY_LIMIT_INVALID: {
    why: ({ max }: { max: number }) => `[vitehub] Labeller bodyLimit must be an integer from 1 to ${max}.`,
    fix: "Set the Labeller bodyLimit option to a whole number of characters from 1 to 100000, or leave it out to keep the default.",
  },
  PRESETS_LABELLER_CLEANUP_AGENT_INVALID: {
    why: "[vitehub] cleanupLabeller() expects an Agent that extends labeller.",
    fix: "Pass the Agent Definition that you made with defineAgent({ extends: labeller, ... }) to cleanupLabeller(), such as the default export of server/agents/inbox.ts.",
  },
  PRESETS_LABELLER_CLEANUP_INVALID: {
    why: "[vitehub] Labeller cleanup must be an object.",
    fix: "Set the Labeller cleanup option to an object of rules, such as { promotions: { label: \"Promotions\", olderThan: 14 } }, or leave it out.",
  },
  PRESETS_LABELLER_CLEANUP_LABEL_NAME_INVALID: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller cleanup rule "${name}" needs a label name without quotes, backslashes, or control characters.`,
    fix: "Rename the label of the cleanup rule that the message names, in labels and in the rule, without quotes, backslashes, or control characters.",
  },
  PRESETS_LABELLER_CLEANUP_LABEL_UNDECLARED: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller cleanup rule "${name}" refers to an undeclared label.`,
    fix: "Set label of the cleanup rule that the message names to a name from the Labeller labels option.",
  },
  PRESETS_LABELLER_CLEANUP_OLDER_THAN_INVALID: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller cleanup rule "${name}" needs olderThan as a positive whole number of days.`,
    fix: "Set olderThan of the cleanup rule that the message names to a whole number of days, such as 14.",
  },
  PRESETS_LABELLER_LABELS_INVALID: {
    why: "[vitehub] Labeller labels must be an object.",
    fix: "Set the Labeller labels option to an object keyed by label name, such as { Work: { description: \"Work mail\" } }.",
  },
  PRESETS_LABELLER_LABEL_COUNT_INVALID: {
    why: "[vitehub] Labeller labels must contain between 1 and 254 labels.",
    fix: "Declare from 1 to 254 labels in the labels option of the Agent that extends labeller.",
  },
  PRESETS_LABELLER_LABEL_NAME_INVALID: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller label "${name}" is reserved or invalid.`,
    fix: "Rename the label that the message names. Use 1 to 225 characters without control characters, and do not use a Gmail system label such as INBOX, SPAM, or NONE.",
  },
  PRESETS_LABELLER_LABEL_SETTINGS_INVALID: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller label "${name}" must be an object.`,
    fix: "Set the label that the message names to an object, such as { description: \"Purchases and invoices\" }.",
  },
  PRESETS_LABELLER_MIN_CONFIDENCE_INVALID: {
    why: "[vitehub] Labeller minConfidence must be between 0 and 1.",
    fix: "Set the Labeller minConfidence option to a number from 0 to 1, such as 0.6, or leave it out to keep the default.",
  },
  PRESETS_LABELLER_OPTION_NOT_BOOLEAN: {
    why: ({ key }: { key: string }) => `[vitehub] Labeller ${key} must be a boolean.`,
    fix: "Set the Labeller option that the message names to true or false, or leave it out to keep the default.",
  },
  PRESETS_LABELLER_PATTERN_INVALID: {
    why: ({ max }: { max: number }) => `[vitehub] Labeller patterns must be non-empty strings of at most ${max} characters.`,
    fix: "Give each rule pattern as a non-empty string of at most 256 characters, or a non-empty array of such strings.",
  },
  PRESETS_LABELLER_REGEX_ESCAPE_INVALID: {
    why: "[vitehub] Labeller regex patterns may only escape literal regex characters.",
    fix: "Escape only literal regex characters in the pattern, such as \\. or \\/. Classes such as \\d and back-references such as \\1 are not supported.",
  },
  PRESETS_LABELLER_REGEX_FLAGS_INVALID: {
    why: "[vitehub] Labeller regex patterns use only bounded syntax and the i, m, s, and u flags.",
    fix: "Write the regex pattern as /source/flags with at most 256 source characters and only the i, m, s, and u flags, such as /invoice/i.",
  },
  PRESETS_LABELLER_REGEX_INVALID: {
    why: "[vitehub] Labeller regex pattern is invalid.",
    fix: "Fix the regex pattern of the rule so that new RegExp() accepts it, or use a plain string pattern.",
  },
  PRESETS_LABELLER_REGEX_SYNTAX_UNSUPPORTED: {
    why: "[vitehub] Labeller regex patterns may not use repetition or grouping.",
    fix: "Remove (), [], {}, *, +, and ? from the regex pattern, or list several plain patterns in an array instead.",
  },
  PRESETS_LABELLER_RULES_INVALID: {
    why: "[vitehub] Labeller rules must be an object.",
    fix: "Set the Labeller rules option to an object keyed by rule name, such as { receipts: { subject: \"invoice\", label: \"Receipts\" } }, or leave it out.",
  },
  PRESETS_LABELLER_RULE_HEADER_INVALID: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller rule "${name}" has an invalid header name.`,
    fix: "Use non-empty header names of at most 1000 characters in the header field of the rule that the message names, such as { \"List-Id\": \"news\" }.",
  },
  PRESETS_LABELLER_RULE_INVALID: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller rule "${name}" must be an object.`,
    fix: "Set the rule that the message names to an object with match fields and a label, such as { from: \"billing@\", label: \"Receipts\" }.",
  },
  PRESETS_LABELLER_RULE_LABEL_MISSING: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller rule "${name}" must declare a label before enabling actions.`,
    fix: "Add label to the rule that the message names, or remove its archive, read, star, and trash actions.",
  },
  PRESETS_LABELLER_RULE_LABEL_UNDECLARED: {
    why: ({ name }: { name: string }) => `[vitehub] Labeller rule "${name}" refers to an undeclared label.`,
    fix: "Set label of the rule that the message names to a name from the Labeller labels option, or add that label to labels.",
  },
  PRESETS_LABELLER_RULE_NESTING_TOO_DEEP: {
    why: "[vitehub] Labeller rules may nest at most eight not clauses.",
    fix: "Nest at most eight not clauses in one rule. Split the rule into several rules instead.",
  },
} as const

export const labellerErrorDiagnostics = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/presets/diagnostics",
  codes: labellerErrorDiagnosticCodes,
})
