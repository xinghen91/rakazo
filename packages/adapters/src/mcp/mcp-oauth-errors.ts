import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SecretNotFoundError } from "@rakazo/adapter-kit";
import { MCP_OAUTH_CLIENT_REQUIRED } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { MCP_DYNAMIC_REGISTRATION_UNSUPPORTED } from "./mcp-server-health.js";

/** Our own text, so callers may show it as is. */
export class McpOAuthServerMismatchError extends ClientError {
  constructor() {
    super(
      "BAD_REQUEST",
      "MCP OAuth authorization server differs from the one this client was first used with; reconfigure the server's OAuth client",
    );
    this.name = "McpOAuthServerMismatchError";
  }
}

/** The authorization server cannot register a client, so the user must enter one. */
export class McpOAuthClientRequiredError extends ClientError {
  /** @param revision The server revision the attempt used. */
  constructor(
    readonly revision: number,
    readonly authorizationServer?: string,
  ) {
    super("BAD_REQUEST", MCP_DYNAMIC_REGISTRATION_UNSUPPORTED, MCP_OAUTH_CLIENT_REQUIRED);
    this.name = "McpOAuthClientRequiredError";
  }
}

/** The server's authorization server could not be reached; trying again later may work. */
export class McpOAuthUnavailableError extends ClientError {
  constructor(message: string, options?: ErrorOptions) {
    super("SERVICE_UNAVAILABLE", message, "SERVICE_UNAVAILABLE", options);
    this.name = "McpOAuthUnavailableError";
  }
}

/** A sign-in that cannot start or finish as asked, or that the server's authorization server refused. */
export class McpOAuthRefusedError extends ClientError {
  constructor(message: string, options?: ErrorOptions) {
    super("BAD_REQUEST", message, "BAD_REQUEST", options);
    this.name = "McpOAuthRefusedError";
  }
}

/** Saving sign-in state failed on our side: a fault to report, whatever the server last answered. */
export class McpOAuthStoreError extends Error {
  constructor(cause: unknown) {
    super("Could not save MCP OAuth state", { cause });
    this.name = "McpOAuthStoreError";
  }
}

export class McpReauthorizationRequiredError extends Error {
  readonly code = "MCP_REAUTHORIZATION_REQUIRED";
  constructor(readonly serverId: string) {
    super("MCP authorization expired. Reconnect this server in MCP settings.");
    this.name = "McpReauthorizationRequiredError";
  }
}

/** Never forward a rejected request's response body to the conversation or health history. */
export function mcpAuthorizationFailure(error: unknown): string | undefined {
  if (error instanceof SecretNotFoundError)
    return "MCP credentials are missing. Reconnect this server in MCP settings.";
  if (error instanceof StreamableHTTPError || error instanceof SseError) {
    if (error.code === 403)
      return "MCP access was denied. Check the account’s tool permissions in MCP settings.";
    if (error.code !== 401) return undefined;
  } else if (!(error instanceof UnauthorizedError)) return undefined;
  return "MCP authorization failed. Reconnect this server in MCP settings.";
}
