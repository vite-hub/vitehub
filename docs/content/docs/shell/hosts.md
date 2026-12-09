---
title: Shell hosts
description: Check what each Shell driver can do, and where Just Bash and the Sandbox driver run.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Capabilities

This table lists what each driver supports. `shell.capabilities` reports the driver of the running Shell, with a reason for each `false` flag. `inspectCapabilities(shell.capabilities)` prints them. A call that needs a missing capability returns `SHELL_OPERATION_UNSUPPORTED`. A test checks the table against the drivers.

| Capability | `just-bash` | `sandbox` |
| --- | --- | --- |
| `processes` | No | No |
| `streaming` | No | No |
| `write` | Yes, with `mode: "write"` | Yes |

## Where each driver runs

Shell has no Vite plugin and generates no host files, so it needs no host setup.

- Just Bash runs in the server process, on every host. It reads and writes the filesystem adapter or Workspace that you give it.
- The Sandbox driver runs each command in the Sandbox that you pass to `sandboxShell()`. It runs where that Sandbox runs, so read [Sandbox hosts](/docs/sandbox/hosts) for the host.

Read [Shell configuration](/docs/shell/configure#drivers) to choose a driver.
