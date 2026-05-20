import { timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import {
  AgentHttpError,
  AmneziaManager,
  type CreateAccessInput,
} from "./amnezia-manager";
import { getAgentEnv, type AgentEnv } from "./env";

const MAX_BODY_BYTES = 1024 * 1024;

const env = getAgentEnv();
const manager = new AmneziaManager({
  addPsk: env.AMNEZIA_AGENT_ADD_PSK,
  clientNamePrefix: env.AMNEZIA_AGENT_CLIENT_NAME_PREFIX,
  commandTimeoutMs: env.AMNEZIA_AGENT_COMMAND_TIMEOUT_MS,
  dataDir: env.AMNEZIA_AGENT_DATA_DIR,
  scriptPath: env.AMNEZIA_AGENT_SCRIPT_PATH,
  useSudo: env.AMNEZIA_AGENT_USE_SUDO,
});
const server = createServer((request, response) => {
  void handleRequest(request, response).catch((error) => {
    handleError(response, error);
  });
});

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
) {
  const method = request.method ?? "GET";
  const url = new URL(
    request.url ?? "/",
    `http://${request.headers.host ?? "localhost"}`,
  );

  if (method === "GET" && url.pathname === "/health") {
    sendJson(response, 200, await manager.getHealth());
    return;
  }

  verifyAuthorization(request, env);

  if (method === "POST" && url.pathname === "/v1/accesses") {
    const body = parseCreateAccessInput(await readJsonBody(request));
    sendJson(response, 200, await manager.createAccess(body));
    return;
  }

  const accessRouteMatch = url.pathname.match(/^\/v1\/accesses\/(.+)$/);

  if (accessRouteMatch?.[1]) {
    const accessId = decodeURIComponent(accessRouteMatch[1]);

    if (!accessId) {
      throw new AgentHttpError(400, "accessId is required");
    }

    if (method === "GET") {
      sendJson(response, 200, await manager.getAccessDetails(accessId));
      return;
    }

    if (method === "DELETE") {
      sendJson(response, 200, await manager.deleteAccess(accessId));
      return;
    }
  }

  sendJson(response, 404, {
    error: "Not found",
    message: "Not found",
    status: "error",
  });
}

function verifyAuthorization(request: IncomingMessage, runtimeEnv: AgentEnv) {
  const authorization = getHeaderValue(request.headers.authorization);
  const token = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice("bearer ".length).trim()
    : null;

  if (!token || !safeTokenEqual(token, runtimeEnv.AMNEZIA_AGENT_TOKEN)) {
    throw new AgentHttpError(401, "Invalid Amnezia agent token");
  }
}

async function readJsonBody(request: IncomingMessage) {
  const chunks = [] as Buffer[];
  let totalBytes = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;

    if (totalBytes > MAX_BODY_BYTES) {
      throw new AgentHttpError(413, "Request body is too large");
    }

    chunks.push(buffer);
  }

  if (chunks.length === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new AgentHttpError(400, "Request body must be valid JSON");
  }
}

function parseCreateAccessInput(value: unknown): CreateAccessInput {
  if (!isRecord(value)) {
    throw new AgentHttpError(400, "Request body must be a JSON object");
  }

  const accessId = readRequiredString(value, "accessId", 512);

  return {
    accessId,
    description: readNullableString(value, "description"),
    deviceLimit: readNullableNumber(value, "deviceLimit"),
    email: readNullableString(value, "email"),
    expiresAt: readNullableString(value, "expiresAt"),
    status: readOptionalString(value, "status"),
    subscriptionId: readOptionalString(value, "subscriptionId"),
    trafficLimitBytes: readNullableNumber(value, "trafficLimitBytes"),
    trafficPolicy: readOptionalString(value, "trafficPolicy"),
    username: readOptionalString(value, "username"),
  };
}

function readRequiredString(
  payload: Record<string, unknown>,
  key: string,
  maxLength: number,
) {
  const value = payload[key];

  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maxLength
  ) {
    throw new AgentHttpError(400, `${key} must be a non-empty string`);
  }

  return value;
}

function readOptionalString(payload: Record<string, unknown>, key: string) {
  const value = payload[key];

  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new AgentHttpError(400, `${key} must be a string`);
  }

  return value;
}

function readNullableString(payload: Record<string, unknown>, key: string) {
  const value = payload[key];

  if (value === undefined) {
    return undefined;
  }

  if (value === null) {
    return null;
  }

  if (typeof value !== "string") {
    throw new AgentHttpError(400, `${key} must be a string or null`);
  }

  return value;
}

function readNullableNumber(payload: Record<string, unknown>, key: string) {
  const value = payload[key];

  if (value === undefined) {
    return undefined;
  }

  if (value === null) {
    return null;
  }

  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new AgentHttpError(
      400,
      `${key} must be a non-negative number or null`,
    );
  }

  return value;
}

function handleError(response: ServerResponse, error: unknown) {
  if (error instanceof AgentHttpError) {
    sendJson(response, error.statusCode, {
      details: error.details,
      error: error.message,
      message: error.message,
      status: "error",
    });
    return;
  }

  log("error", "Unhandled Amnezia agent error", { error });
  sendJson(response, 500, {
    error: "Internal server error",
    message: "Internal server error",
    status: "error",
  });
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  payload: unknown,
) {
  if (response.headersSent) {
    return;
  }

  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

function safeTokenEqual(actual: string, expected: string) {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);

  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function getHeaderValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0] ?? "";
  }

  return value ?? "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function log(
  level: AgentEnv["AMNEZIA_AGENT_LOG_LEVEL"],
  message: string,
  meta = {},
) {
  if (env.AMNEZIA_AGENT_LOG_LEVEL === "silent") {
    return;
  }

  const payload = {
    level,
    message,
    time: new Date().toISOString(),
    ...meta,
  };

  if (level === "error" || level === "fatal") {
    console.error(JSON.stringify(payload));
    return;
  }

  console.log(JSON.stringify(payload));
}

const closeServer = (signal: string) => {
  log("info", "Shutting down Amnezia agent", { signal });
  server.close(() => process.exit(0));
};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => closeServer(signal));
}

server.listen(env.AMNEZIA_AGENT_PORT, env.AMNEZIA_AGENT_HOST, () => {
  log("info", "Amnezia agent started", {
    host: env.AMNEZIA_AGENT_HOST,
    port: env.AMNEZIA_AGENT_PORT,
  });
});
