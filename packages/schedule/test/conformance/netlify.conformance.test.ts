import { netlifyScheduleCapabilities } from "../../src/capabilities.ts"
import { executeStaticSchedule } from "../../src/runtime/static.ts"
import { defineScheduleConformanceSuite } from "./spec.ts"
import { defineStaticHost } from "./static-host.ts"

defineScheduleConformanceSuite(defineStaticHost({ capabilities: netlifyScheduleCapabilities, execute: executeStaticSchedule, name: "netlify" }))
