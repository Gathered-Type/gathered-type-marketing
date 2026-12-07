import { spawn } from "node:child_process";
import { access, constants, lstat, open, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BackupError } from "./backup-policy.mjs";

const root = "/var/lib/ghost/content";
const script = fileURLToPath(new URL("./backup-content.py", import.meta.url));

export async function contentAvailability() {
  // A bind mount may have the same device number as its parent. Check the
  // container's mount table and refuse to use either a bare dir or a writable mount.
  if (process.platform !== "linux") return "unconfigured";
  try {
    const mounts = await readFile("/proc/self/mountinfo", "utf8");
    const readOnlyMount = mounts.split("\n").some((line) => {
      const fields = line.split(" ");
      return fields[4] === root && fields[5].split(",").includes("ro");
    });
    if (!readOnlyMount) return "unconfigured";
    await access(root, constants.R_OK | constants.X_OK);
    return "ready";
  } catch {
    return "unavailable";
  }
}

// The operator writes the marker through Ghost's writable mount. The active
// theme setting row ID binds it to this database, even for identical themes.
export async function contentIdentity(directory, theme) {
  if (!/^[0-9a-f]{24}$/.test(theme?.id ?? "") ||
      typeof theme.value !== "string" || !theme.value ||
      theme.value === "." || theme.value === ".." || /[/\\\0]/.test(theme.value)) return false;
  let marker;
  try {
    for (const path of ["settings", "themes"]) {
      if (!(await lstat(join(directory, path))).isDirectory()) return false;
    }
    const themePath = join(directory, "themes", theme.value);
    const active = await lstat(themePath);
    if (active.isDirectory()) {
      if (!(await lstat(join(themePath, "package.json"))).isFile()) return false;
    } else {
      // Ghost's Docker image installs the bundled themes as these exact
      // links. The targets exist in Ghost's container, not in Studio.
      if (!active.isSymbolicLink() || !["source", "casper"].includes(theme.value) ||
          await readlink(themePath) !== `/var/lib/ghost/current/content/themes/${theme.value}`) return false;
    }
    marker = await open(join(directory, ".studio-content-id"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await marker.stat();
    if (!info.isFile() || info.size > 25) return false;
    const value = Buffer.alloc(26);
    const { bytesRead } = await marker.read(value, 0, value.length, 0);
    return value.subarray(0, bytesRead).toString("utf8") === theme.id + "\n";
  } catch {
    return false;
  } finally { await marker?.close(); }
}

export const mountedContentIdentity = (theme) => contentIdentity(root, theme);

export function startContentArchive(signal) {
  const cancel = new AbortController();
  const operation = AbortSignal.any([signal, cancel.signal]);
  let child;
  let exited;
  let stats;

  async function* body() {
    operation.throwIfAborted();
    child = spawn("python3", ["-I", script, root], {
      env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
      stdio: ["ignore", "pipe", "pipe"], signal: operation, killSignal: "SIGKILL",
    });
    // Start when the uploader pulls, so a small writer cannot exit before
    // stdout has a consumer. Only clean exit and a report allow completion.
    let spawnError;
    child.on("error", (error) => { spawnError = error; });
    let report = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { report = (report + chunk).slice(-131072); });
    exited = new Promise((resolve) => child.once("close", resolve));
    try {
      for await (const chunk of child.stdout) yield chunk;
    } catch {
      operation.throwIfAborted();
      throw new BackupError("archive_failed");
    }
    const code = await exited;
    operation.throwIfAborted();
    if (spawnError || code !== 0) throw new BackupError("archive_failed");
    try { stats = JSON.parse(report); }
    catch { throw new BackupError("archive_failed"); }
  }

  return {
    body: body(),
    report: () => stats,
    async close() {
      cancel.abort();
      child?.stdout.destroy();
      await exited;
    },
  };
}
