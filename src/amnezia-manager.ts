import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export type AccessStatus = "ready" | "revoked";

export type CreateAccessInput = {
  accessId: string;
  description?: string | null | undefined;
  deviceLimit?: number | null | undefined;
  email?: string | null | undefined;
  expiresAt?: string | null | undefined;
  status?: string | undefined;
  subscriptionId?: string | undefined;
  trafficLimitBytes?: number | null | undefined;
  trafficPolicy?: string | undefined;
  username?: string | undefined;
};

export type AccessDetails = {
  accessId: string;
  accessUrl: string | null;
  clientName: string;
  config: string | null;
  configText: string | null;
  status: AccessStatus;
  vpnUri: string | null;
};

type CommandResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  stdout: string;
};

type AmneziaManagerOptions = {
  addPsk: boolean;
  clientNamePrefix: string;
  commandTimeoutMs: number;
  dataDir: string;
  scriptPath: string;
  useSudo: boolean;
};

type AccessMetadata = {
  accessId: string;
  createdAt: string;
  input: CreateAccessInput;
  updatedAt: string;
};

const MAX_COMMAND_OUTPUT_BYTES = 64 * 1024;

export class AgentHttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = "AgentHttpError";
  }
}

export class AmneziaManager {
  private operationQueue = Promise.resolve();
  private readonly metadataDir: string;

  constructor(private readonly options: AmneziaManagerOptions) {
    this.metadataDir = path.join(options.dataDir, ".amnezia-agent");
  }

  async getHealth() {
    return {
      dataDir: this.options.dataDir,
      scriptExists: await fileExists(this.options.scriptPath),
      status: "ok",
    };
  }

  async createAccess(input: CreateAccessInput) {
    return this.enqueue(async () => {
      await this.assertScriptExists();

      const clientName = this.getClientName(input.accessId);
      const existing = await this.readAccessFiles(input.accessId);

      if (existing) {
        await this.writeMetadata(clientName, input);
        return existing;
      }

      const args = ["add", clientName];

      if (this.options.addPsk) {
        args.push("--psk");
      }

      const result = await this.runManageCommand(args);
      const created = await this.readAccessFiles(input.accessId);

      if (!created) {
        throw new AgentHttpError(
          500,
          "AmneziaWG client files were not created",
          {
            stderr: result.stderr,
            stdout: result.stdout,
          },
        );
      }

      await this.writeMetadata(clientName, input);
      return created;
    });
  }

  async deleteAccess(accessId: string) {
    return this.enqueue(async () => {
      await this.assertScriptExists();

      const clientName = this.getClientName(accessId);
      const existing = await this.readAccessFiles(accessId);

      if (!existing) {
        throw new AgentHttpError(404, "AmneziaWG access was not found");
      }

      const result = await this.runManageCommand(["remove", clientName]);
      const stillExists = await this.readAccessFiles(accessId);

      if (stillExists) {
        throw new AgentHttpError(
          500,
          "AmneziaWG client files were not removed",
          {
            stderr: result.stderr,
            stdout: result.stdout,
          },
        );
      }

      await rm(this.getMetadataPath(clientName), { force: true });

      return {
        accessId,
        accessUrl: null,
        clientName,
        config: null,
        configText: null,
        status: "revoked" as const,
        vpnUri: null,
      };
    });
  }

  async getAccessDetails(accessId: string) {
    const details = await this.readAccessFiles(accessId);

    if (!details) {
      throw new AgentHttpError(404, "AmneziaWG access was not found");
    }

    return details;
  }

  private async assertScriptExists() {
    if (!(await fileExists(this.options.scriptPath))) {
      throw new AgentHttpError(
        503,
        "AmneziaWG management script was not found",
        {
          scriptPath: this.options.scriptPath,
        },
      );
    }
  }

  private async enqueue<T>(operation: () => Promise<T>) {
    const result = this.operationQueue.then(operation, operation);

    this.operationQueue = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  private getClientName(accessId: string) {
    const hash = createHash("sha256")
      .update(accessId)
      .digest("hex")
      .slice(0, 32);
    const prefix = sanitizeClientNamePrefix(this.options.clientNamePrefix);

    return `${prefix}_${hash}`;
  }

  private getMetadataPath(clientName: string) {
    return path.join(this.metadataDir, `${clientName}.json`);
  }

  private getClientFilePath(clientName: string, extension: "conf" | "vpnuri") {
    return path.join(this.options.dataDir, `${clientName}.${extension}`);
  }

  private async readAccessFiles(
    accessId: string,
  ): Promise<AccessDetails | null> {
    const clientName = this.getClientName(accessId);
    const config = await readOptionalFile(
      this.getClientFilePath(clientName, "conf"),
    );
    const vpnUri = (
      await readOptionalFile(this.getClientFilePath(clientName, "vpnuri"))
    )?.trim();

    if (!config && !vpnUri) {
      return null;
    }

    return {
      accessId,
      accessUrl: vpnUri ?? null,
      clientName,
      config: config ?? null,
      configText: config ?? null,
      status: "ready",
      vpnUri: vpnUri ?? null,
    };
  }

  private async writeMetadata(clientName: string, input: CreateAccessInput) {
    const now = new Date().toISOString();
    const metadataPath = this.getMetadataPath(clientName);
    const existing = await readJson<AccessMetadata>(metadataPath);
    const metadata = {
      accessId: input.accessId,
      createdAt: existing?.createdAt ?? now,
      input,
      updatedAt: now,
    } satisfies AccessMetadata;

    await mkdir(this.metadataDir, { recursive: true, mode: 0o700 });
    await writeFile(metadataPath, JSON.stringify(metadata, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  private runManageCommand(args: string[]) {
    const command = this.options.useSudo ? "sudo" : "bash";
    const commandArgs = this.options.useSudo
      ? ["-n", "bash", this.options.scriptPath, ...args]
      : [this.options.scriptPath, ...args];

    return new Promise<CommandResult>((resolve, reject) => {
      const child = spawn(command, commandArgs, {
        env: {
          ...process.env,
          LC_ALL: "C",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 3000).unref();
      }, this.options.commandTimeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout = appendOutput(stdout, chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = appendOutput(stderr, chunk);
      });
      child.stdin?.end(args[0] === "remove" ? "y\n" : undefined);
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(
          new AgentHttpError(500, "Failed to start AmneziaWG script", error),
        );
      });
      child.once("close", (code, signal) => {
        clearTimeout(timeout);

        if (timedOut) {
          reject(new AgentHttpError(504, "AmneziaWG script timed out"));
          return;
        }

        if (code !== 0) {
          reject(
            new AgentHttpError(500, "AmneziaWG script failed", {
              code,
              signal,
              stderr,
              stdout,
            }),
          );
          return;
        }

        resolve({ code, signal, stderr, stdout });
      });
    });
  }
}

function sanitizeClientNamePrefix(value: string) {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 24);

  return sanitized.length > 0 ? sanitized : "svp";
}

function appendOutput(current: string, chunk: Buffer) {
  const next = current + chunk.toString("utf8");

  return next.length > MAX_COMMAND_OUTPUT_BYTES
    ? next.slice(next.length - MAX_COMMAND_OUTPUT_BYTES)
    : next;
}

async function fileExists(filePath: string) {
  try {
    const stats = await stat(filePath);
    return stats.isFile();
  } catch (error) {
    if (isNotFoundError(error)) {
      return false;
    }

    throw error;
  }
}

async function readOptionalFile(filePath: string) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }

    throw error;
  }
}

async function readJson<T>(filePath: string) {
  const content = await readOptionalFile(filePath);

  if (!content) {
    return null;
  }

  return JSON.parse(content) as T;
}

function isNotFoundError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
