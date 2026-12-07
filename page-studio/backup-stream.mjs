import { execFile, spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGzip } from "node:zlib";
import { BackupError } from "./backup-policy.mjs";

const binary = "mysqldump";
const clientEnv = () => ({ PATH: process.env.PATH, MYSQL_TEST_LOGIN_FILE: "/dev/null" });

export async function dumpVersion(signal) {
  try {
    const { stdout } = await promisify(execFile)(binary, ["--no-defaults", "--version"], {
      env: clientEnv(), signal, timeout: 5000, killSignal: "SIGKILL",
    });
    const match = stdout.match(/\bVer\s+(\d+\.\d+\.\d+)\b/);
    if (!match || !/MySQL Community Server/i.test(stdout)) throw new BackupError("dump_client");
    return match[1];
  } catch (error) {
    signal.throwIfAborted();
    if (error.code === "ENOENT") throw new BackupError("dump_missing");
    throw new BackupError("dump_client");
  }
}

function dumpError(stderr) {
  // Map known diagnostics to stable codes. Raw stderr can contain SQL, data,
  // credentials or upstream-controlled text.
  if (/access denied|command denied|insufficient privileges/i.test(stderr))
    return new BackupError("dump_permissions");
  if (/lost connection|can't connect|server has gone away/i.test(stderr))
    return new BackupError("dump_connection");
  return new BackupError("dump_failed");
}

export function startDump(source, signal) {
  const cancel = new AbortController();
  const operation = AbortSignal.any([signal, cancel.signal]);
  const child = spawn(binary, [
    "--no-defaults", "--protocol=TCP", "--ssl-mode=REQUIRED",
    "--host=" + source.host, "--port=" + source.port, "--user=" + source.user,
    "--single-transaction", "--quick", "--skip-lock-tables", "--routines", "--events", "--triggers",
    "--hex-blob", "--default-character-set=utf8mb4", "--no-tablespaces", "--set-gtid-purged=OFF",
    "--", source.database,
  ], {
    env: { ...clientEnv(), MYSQL_PWD: source.password },
    stdio: ["ignore", "pipe", "pipe"], signal: operation, killSignal: "SIGKILL",
  });
  let stderr = "";
  let spawnError;
  child.on("error", (error) => { spawnError = error; });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4096); });
  const exited = new Promise((resolve) => child.once("close", resolve));
  const gzip = createGzip();
  const compressed = pipeline(child.stdout, gzip, { signal: operation }).then(() => null, (error) => error);

  async function* body() {
    for await (const chunk of gzip) yield chunk;
    const code = await exited;
    operation.throwIfAborted();
    if (spawnError?.code === "ENOENT") throw new BackupError("dump_missing");
    if (spawnError || code !== 0) throw dumpError(stderr);
    if (await compressed) throw new BackupError("dump_failed");
    // Only a successful dump may reach clean EOF from the uploader's viewpoint.
  }

  return {
    body: body(),
    async close() {
      cancel.abort();
      await Promise.all([exited, compressed]);
    },
  };
}
