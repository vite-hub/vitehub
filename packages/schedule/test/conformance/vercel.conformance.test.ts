import { vercelScheduleCapabilities } from "../../src/capabilities.ts"
import { executeStaticSchedule } from "../../src/runtime/execute.ts"
import { defineScheduleConformanceSuite } from "./spec.ts"
import { defineStaticHost } from "./static-host.ts"

defineScheduleConformanceSuite(defineStaticHost({ capabilities: vercelScheduleCapabilities, execute: executeStaticSchedule, name: "vercel" }))
