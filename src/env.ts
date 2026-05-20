const LOG_LEVELS = new Set([
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
] as const);

export type AgentEnv = {
  AMNEZIA_AGENT_ADD_PSK: boolean;
  AMNEZIA_AGENT_CLIENT_NAME_PREFIX: string;
  AMNEZIA_AGENT_COMMAND_TIMEOUT_MS: number;
  AMNEZIA_AGENT_DATA_DIR: string;
  AMNEZIA_AGENT_HOST: string;
  AMNEZIA_AGENT_LOG_LEVEL:
    | "fatal"
    | "error"
    | "warn"
    | "info"
    | "debug"
    | "trace"
    | "silent";
  AMNEZIA_AGENT_PORT: number;
  AMNEZIA_AGENT_SCRIPT_PATH: string;
  AMNEZIA_AGENT_TOKEN: string;
  AMNEZIA_AGENT_USE_SUDO: boolean;
};

export function getAgentEnv(): AgentEnv {
  const logLevel = getString("AMNEZIA_AGENT_LOG_LEVEL", "info");

  if (!LOG_LEVELS.has(logLevel as AgentEnv["AMNEZIA_AGENT_LOG_LEVEL"])) {
    throw new Error(`Invalid AMNEZIA_AGENT_LOG_LEVEL: ${logLevel}`);
  }

  return {
    AMNEZIA_AGENT_ADD_PSK: getBoolean("AMNEZIA_AGENT_ADD_PSK", false),
    AMNEZIA_AGENT_CLIENT_NAME_PREFIX: getString(
      "AMNEZIA_AGENT_CLIENT_NAME_PREFIX",
      "svp",
    ),
    AMNEZIA_AGENT_COMMAND_TIMEOUT_MS: getPositiveInteger(
      "AMNEZIA_AGENT_COMMAND_TIMEOUT_MS",
      30000,
    ),
    AMNEZIA_AGENT_DATA_DIR: getString("AMNEZIA_AGENT_DATA_DIR", "/root/awg"),
    AMNEZIA_AGENT_HOST: getString("AMNEZIA_AGENT_HOST", "127.0.0.1"),
    AMNEZIA_AGENT_LOG_LEVEL: logLevel as AgentEnv["AMNEZIA_AGENT_LOG_LEVEL"],
    AMNEZIA_AGENT_PORT: getPositiveInteger("AMNEZIA_AGENT_PORT", 3105),
    AMNEZIA_AGENT_SCRIPT_PATH: getString(
      "AMNEZIA_AGENT_SCRIPT_PATH",
      "/root/awg/manage_amneziawg.sh",
    ),
    AMNEZIA_AGENT_TOKEN: getRequiredToken("AMNEZIA_AGENT_TOKEN"),
    AMNEZIA_AGENT_USE_SUDO: getBoolean("AMNEZIA_AGENT_USE_SUDO", false),
  };
}

function getString(name: string, fallback: string) {
  const value = process.env[name]?.trim();

  return value && value.length > 0 ? value : fallback;
}

function getRequiredToken(name: string) {
  const value = process.env[name]?.trim();

  if (!value || value.length < 24) {
    throw new Error(`${name} must be at least 24 characters long`);
  }

  return value;
}

function getPositiveInteger(name: string, fallback: number) {
  const raw = process.env[name]?.trim();

  if (!raw) {
    return fallback;
  }

  const value = Number(raw);

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }

  return value;
}

function getBoolean(name: string, fallback: boolean) {
  const raw = process.env[name]?.trim().toLowerCase();

  if (!raw) {
    return fallback;
  }

  if (["1", "true", "yes", "on"].includes(raw)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(raw)) {
    return false;
  }

  throw new Error(`${name} must be a boolean`);
}
