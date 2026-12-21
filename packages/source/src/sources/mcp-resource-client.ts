import { Protocol } from "@modelcontextprotocol/sdk/shared/protocol.js"
import {
  InitializeResultSchema,
  LATEST_PROTOCOL_VERSION,
  ListResourcesResultSchema,
  ReadResourceResultSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js"

import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import type {
  CancelledNotification,
  EmptyResult,
  InitializedNotification,
  InitializeRequest,
  InitializeResult,
  ListResourcesRequest,
  ProgressNotification,
  ReadResourceRequest,
} from "@modelcontextprotocol/sdk/types.js"

type ResourceRequest = InitializeRequest | ListResourcesRequest | ReadResourceRequest
type ResourceNotification = InitializedNotification | CancelledNotification | ProgressNotification

export class McpResourceClient extends Protocol<ResourceRequest, ResourceNotification, EmptyResult> {
  private server?: InitializeResult

  override async connect(transport: Transport, options?: RequestOptions) {
    await super.connect(transport)
    if (transport.sessionId !== undefined) return

    const result = await this.request({
      method: "initialize",
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "vitehub-source", version: "0.0.1" },
      },
    }, InitializeResultSchema, options)
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(result.protocolVersion)) {
      throw new Error(`Server's protocol version is not supported: ${result.protocolVersion}`)
    }
    this.server = result
    transport.setProtocolVersion?.(result.protocolVersion)
    await this.notification({ method: "notifications/initialized" })
  }

  getServerVersion() {
    return this.server?.serverInfo
  }

  listResources(params?: ListResourcesRequest["params"], options?: RequestOptions) {
    return this.request({ method: "resources/list", params }, ListResourcesResultSchema, options)
  }

  readResource(params: ReadResourceRequest["params"], options?: RequestOptions) {
    return this.request({ method: "resources/read", params }, ReadResourceResultSchema, options)
  }

  protected assertCapabilityForMethod(method: ResourceRequest["method"]) {
    if (method !== "initialize" && !this.server?.capabilities.resources) {
      throw new Error(`Server does not support resources (required for ${method})`)
    }
  }

  protected assertNotificationCapability(method: string) {
    if (method !== "notifications/initialized" && method !== "notifications/cancelled" && method !== "notifications/progress") {
      throw new Error(`Client does not support ${method}`)
    }
  }

  protected assertRequestHandlerCapability(method: string) {
    if (method !== "ping") throw new Error(`Client does not support ${method}`)
  }

  protected assertTaskCapability(method: string) {
    if (!this.server?.capabilities.tasks?.requests) {
      throw new Error(`Server does not support task creation (required for ${method})`)
    }
  }

  protected assertTaskHandlerCapability(method: string) {
    throw new Error(`Client does not support task creation (required for ${method})`)
  }
}
