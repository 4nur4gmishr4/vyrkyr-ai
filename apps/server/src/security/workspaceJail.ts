import fs from "node:fs";
import path from "node:path";

export class WorkspaceAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceAccessError";
  }
}

export interface WorkspaceEntry {
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

const BLOCKED_NAMES = new Set([".env", ".env.example", "storage.sqlite", "storage.sqlite-wal"]);
const BLOCKED_EXTENSIONS = new Set([".key", ".pem", ".sqlite", ".db"]);
const MAX_FILE_BYTES = 256 * 1024;

function isBlockedFile(relPath: string): boolean {
  const base = path.basename(relPath);
  if (base.startsWith(".") || BLOCKED_NAMES.has(base)) return true;
  const ext = path.extname(base).toLowerCase();
  return BLOCKED_EXTENSIONS.has(ext);
}

/** Resolves a user-supplied relative path strictly inside the realpath-verified workspace root. */
export function resolveSafeWorkspacePath(workspaceRoot: string, targetRelPath: string): string {
  if (!targetRelPath || targetRelPath.includes("\0") || path.isAbsolute(targetRelPath)) {
    throw new WorkspaceAccessError("Invalid workspace path");
  }
  const realRoot = fs.realpathSync(workspaceRoot);
  const candidate = path.resolve(realRoot, targetRelPath);

  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    throw new WorkspaceAccessError("Path traversal outside workspace blocked");
  }

  if (isBlockedFile(targetRelPath)) {
    throw new WorkspaceAccessError("Access to hidden or credential files is blocked");
  }

  if (!fs.existsSync(candidate)) {
    throw new WorkspaceAccessError("Workspace file not found");
  }

  const realTarget = fs.realpathSync(candidate);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    throw new WorkspaceAccessError("Symlink escape outside workspace blocked");
  }

  return realTarget;
}

/** Lists readable non-hidden files inside the workspace root (bounded to 100 entries). */
export function listWorkspaceEntries(workspaceRoot: string): WorkspaceEntry[] {
  if (!fs.existsSync(workspaceRoot)) return [];
  const realRoot = fs.realpathSync(workspaceRoot);
  const entries: WorkspaceEntry[] = [];

  const walk = (dir: string): void => {
    if (entries.length >= 100) return;
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entries.length >= 100) break;
      if (dirent.name.startsWith(".")) continue;
      const fullPath = path.join(dir, dirent.name);
      const rel = path.relative(realRoot, fullPath).replace(/\\/g, "/");
      if (isBlockedFile(rel)) continue;

      let realChild: string;
      try {
        realChild = fs.realpathSync(fullPath);
      } catch {
        continue;
      }
      if (!realChild.startsWith(realRoot + path.sep)) continue;

      const stat = fs.statSync(realChild);
      if (stat.isDirectory()) {
        walk(realChild);
      } else if (stat.isFile()) {
        entries.push({
          path: rel,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      }
    }
  };

  walk(realRoot);
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

export function readSafeWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
): { path: string; content: string; truncated: boolean; sizeBytes: number } {
  const safePath = resolveSafeWorkspacePath(workspaceRoot, relPath);
  const stat = fs.statSync(safePath);
  if (!stat.isFile()) {
    throw new WorkspaceAccessError("Target is not a regular file");
  }

  const truncated = stat.size > MAX_FILE_BYTES;
  const fd = fs.openSync(safePath, "r");
  try {
    const readLen = Math.min(stat.size, MAX_FILE_BYTES);
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, 0);
    return {
      path: relPath,
      content: buf.toString("utf8"),
      truncated,
      sizeBytes: stat.size,
    };
  } finally {
    fs.closeSync(fd);
  }
}
