import { lstat, open, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { tr } from "../i18n.js";
import { ensureParentDir, writeFileAtomic } from "../storage/atomic-write.js";
import type { ToolContext, ToolSuccess } from "./types.js";

const HARD_READ_LIMIT = 4 * 1024 * 1024;
const SEARCH_READ_LIMIT = 2 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".csv",
  ".tsv",
  ".log",
  ".xml",
  ".yaml",
  ".yml",
  ".html",
  ".htm",
  ".ini",
  ".conf",
  ".ts",
  ".js",
  ".py",
]);

const IMAGE_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "dist",
  "build",
  ".next",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
]);

function normalizeExtension(extension: string): string {
  const trimmed = extension.trim().toLowerCase();
  if (trimmed === "") {
    return "";
  }
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, Math.min(buffer.length, 8192)).includes(0);
}

function describeBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface DirEntryInfo {
  path: string;
  name: string;
  type: "file" | "directory" | "symlink" | "other";
  size?: number;
  modifiedAt?: string;
}

export const FsListDirArgs = z.object({
  path: z.string().min(1).optional(),
  depth: z.number().int().min(1).max(5).default(2),
  extensions: z.array(z.string().min(1)).min(1).optional(),
  maxEntries: z.number().int().min(1).max(2000).default(500),
});
export type FsListDirArgsType = z.infer<typeof FsListDirArgs>;

export async function fsListDir(
  args: FsListDirArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  if (!args.path) {
    const roots = [...ctx.guard.whitelistPaths];
    return {
      ok: true,
      summary: tr(`当前授权目录共 ${roots.length} 个`, `${roots.length} authorized director${roots.length === 1 ? "y" : "ies"}`),
      data: { roots },
    };
  }
  const root = await ctx.guard.resolveExisting(args.path);
  const rootStats = await stat(root);
  if (!rootStats.isDirectory()) {
    throw new BridgeError("NOT_A_DIRECTORY", `目标不是目录: ${root}`);
  }
  const extensions = args.extensions?.map(normalizeExtension).filter((ext) => ext !== "");
  const entries: DirEntryInfo[] = [];
  let truncated = false;

  const walk = async (dir: string, level: number): Promise<void> => {
    if (truncated) {
      return;
    }
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (level > 1 && (code === "EACCES" || code === "EPERM" || code === "ENOENT")) {
        return;
      }
      throw error;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const dirent of dirents) {
      if (entries.length >= args.maxEntries) {
        truncated = true;
        return;
      }
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        entries.push({ path: full, name: dirent.name, type: "directory" });
        if (level < args.depth) {
          await walk(full, level + 1);
        }
        continue;
      }
      if (dirent.isFile()) {
        if (
          extensions &&
          extensions.length > 0 &&
          !extensions.includes(path.extname(full).toLowerCase())
        ) {
          continue;
        }
        const info = await stat(full).catch(() => null);
        entries.push({
          path: full,
          name: dirent.name,
          type: "file",
          size: info?.size,
          modifiedAt: info?.mtime.toISOString(),
        });
        continue;
      }
      entries.push({
        path: full,
        name: dirent.name,
        type: dirent.isSymbolicLink() ? "symlink" : "other",
      });
    }
  };

  await walk(root, 1);
  return {
    ok: true,
    summary: tr(
      `列出 ${entries.length} 个条目${truncated ? "（已达上限，已截断）" : ""}`,
      `Listed ${entries.length} entr${entries.length === 1 ? "y" : "ies"}${truncated ? " (limit reached, truncated)" : ""}`,
    ),
    truncated,
    data: { root, depth: args.depth, entries },
  };
}

export const FsSearchFilesArgs = z.object({
  root: z.string().min(1).optional(),
  query: z.string().min(1),
  match: z.enum(["name", "content"]).default("name"),
  extensions: z.array(z.string().min(1)).min(1).optional(),
  maxResults: z.number().int().min(1).max(200).default(50),
  maxDepth: z.number().int().min(1).max(10).default(5),
});
export type FsSearchFilesArgsType = z.infer<typeof FsSearchFilesArgs>;

interface SearchMatch {
  path: string;
  name: string;
  line?: number;
  preview?: string;
}

async function readTextFileLimited(filePath: string): Promise<string | null> {
  const info = await stat(filePath).catch(() => null);
  if (!info || !info.isFile() || info.size > SEARCH_READ_LIMIT) {
    return null;
  }
  const buffer = await readFile(filePath);
  if (looksBinary(buffer)) {
    return null;
  }
  return buffer.toString("utf8");
}

export async function fsSearchFiles(
  args: FsSearchFilesArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const roots: string[] = [];
  if (args.root) {
    roots.push(await ctx.guard.resolveExisting(args.root));
  } else {
    for (const root of ctx.guard.whitelistPaths) {
      try {
        roots.push(await ctx.guard.resolveExisting(root));
      } catch {
        continue;
      }
    }
  }
  if (roots.length === 0) {
    throw new BridgeError("NOT_FOUND", "没有可搜索的授权目录");
  }
  const extensions = args.extensions?.map(normalizeExtension).filter((ext) => ext !== "");
  const needle = args.query.toLowerCase();
  const matches: SearchMatch[] = [];
  let scannedFiles = 0;
  let truncated = false;

  const record = (match: SearchMatch): void => {
    matches.push(match);
    if (matches.length >= args.maxResults) {
      truncated = true;
    }
  };

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (truncated) {
      return;
    }
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (depth > 1 && (code === "EACCES" || code === "EPERM" || code === "ENOENT")) {
        return;
      }
      throw error;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const dirent of dirents) {
      if (truncated) {
        return;
      }
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (SKIP_DIRS.has(dirent.name.toLowerCase())) {
          continue;
        }
        if (depth < args.maxDepth) {
          await walk(full, depth + 1);
        }
        continue;
      }
      if (!dirent.isFile()) {
        continue;
      }
      const extension = path.extname(full).toLowerCase();
      if (extensions && extensions.length > 0 && !extensions.includes(extension)) {
        continue;
      }
      scannedFiles += 1;
      if (args.match === "name") {
        if (dirent.name.toLowerCase().includes(needle)) {
          record({ path: full, name: dirent.name });
        }
        continue;
      }
      if (!TEXT_EXTENSIONS.has(extension)) {
        continue;
      }
      const content = await readTextFileLimited(full);
      if (content === null) {
        continue;
      }
      const lines = content.split(/\r?\n/);
      const index = lines.findIndex((line) => line.toLowerCase().includes(needle));
      if (index >= 0) {
        record({
          path: full,
          name: dirent.name,
          line: index + 1,
          preview: (lines[index] ?? "").trim().slice(0, 160),
        });
      }
    }
  };

  for (const root of roots) {
    if (truncated) {
      break;
    }
    await walk(root, 1);
  }

  return {
    ok: true,
    summary: tr(
      `扫描 ${roots.length} 个授权目录、${scannedFiles} 个文件，命中 ${matches.length} 个${
        truncated ? "（结果已截断）" : ""
      }`,
      `Scanned ${roots.length} authorized directories and ${scannedFiles} files; ${matches.length} match(es)${
        truncated ? " (results truncated)" : ""
      }`,
    ),
    truncated,
    data: { roots, query: args.query, match: args.match, matches, scannedFiles },
  };
}

export const FsReadTextArgs = z.object({
  path: z.string().min(1),
  maxBytes: z.number().int().min(1).max(HARD_READ_LIMIT).default(262144),
});
export type FsReadTextArgsType = z.infer<typeof FsReadTextArgs>;

export async function fsReadText(
  args: FsReadTextArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const canonical = await ctx.guard.resolveExisting(args.path);
  const info = await stat(canonical);
  if (info.isDirectory()) {
    throw new BridgeError("NOT_A_FILE", `目标是目录，无法作为文本读取: ${canonical}`);
  }
  if (!info.isFile()) {
    throw new BridgeError("NOT_A_FILE", `目标不是普通文件: ${canonical}`);
  }
  const readSize = Math.min(info.size, args.maxBytes);
  const buffer = Buffer.alloc(readSize);
  let bytesRead = 0;
  if (readSize > 0) {
    const handle = await open(canonical, "r");
    try {
      const readResult = await handle.read(buffer, 0, readSize, 0);
      bytesRead = readResult.bytesRead;
    } finally {
      await handle.close();
    }
  }
  const actual = buffer.subarray(0, bytesRead);
  if (looksBinary(actual)) {
    throw new BridgeError("BINARY_FILE", `检测到二进制内容，拒绝按文本读取: ${canonical}`);
  }
  const truncated = info.size > bytesRead;
  return {
    ok: true,
    summary: tr(
      `读取 ${bytesRead} 字节${truncated ? `（文件共 ${info.size} 字节，已截断）` : ""}`,
      `Read ${bytesRead} bytes${truncated ? ` (file is ${info.size} bytes, truncated)` : ""}`,
    ),
    truncated,
    data: { path: canonical, content: actual.toString("utf8"), bytes: info.size, returnedBytes: bytesRead },
    artifacts: [{ path: canonical, bytes: info.size }],
  };
}

export const FsReadImageArgs = z.object({
  path: z.string().min(1),
  maxBytes: z.number().int().min(1).max(DEFAULT_MAX_IMAGE_BYTES).default(DEFAULT_MAX_IMAGE_BYTES),
});
export type FsReadImageArgsType = z.infer<typeof FsReadImageArgs>;

export async function fsReadImage(
  args: FsReadImageArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const canonical = await ctx.guard.resolveExisting(args.path);
  const info = await stat(canonical);
  if (info.isDirectory()) {
    throw new BridgeError("NOT_A_FILE", `目标是目录，无法作为图片读取: ${canonical}`);
  }
  if (!info.isFile()) {
    throw new BridgeError("NOT_A_FILE", `目标不是普通文件: ${canonical}`);
  }
  const extension = path.extname(canonical).toLowerCase();
  const mimeType = IMAGE_MIME_TYPES[extension];
  if (mimeType === undefined) {
    throw new BridgeError(
      "UNSUPPORTED_IMAGE_TYPE",
      `不支持的图片格式: ${extension || "(无扩展名)"}；支持 .png/.jpg/.jpeg/.webp/.gif`,
    );
  }
  if (info.size === 0) {
    throw new BridgeError("EMPTY_FILE", `图片文件为空: ${canonical}`);
  }
  if (info.size > args.maxBytes) {
    throw new BridgeError(
      "IMAGE_TOO_LARGE",
      `图片大小 ${describeBytes(info.size)} 超过上限 ${describeBytes(args.maxBytes)}: ${canonical}`,
    );
  }
  const buffer = await readFile(canonical);
  const image = {
    fileName: path.basename(canonical),
    mimeType,
    base64: buffer.toString("base64"),
    sizeBytes: buffer.length,
  };
  return {
    ok: true,
    summary: tr(
      `读取图片 ${image.fileName}（${describeBytes(image.sizeBytes)}，${mimeType}）`,
      `Read image ${image.fileName} (${describeBytes(image.sizeBytes)}, ${mimeType})`,
    ),
    data: image,
    images: [image],
    artifacts: [{ path: canonical, bytes: image.sizeBytes, mimeType }],
  };
}

export const FsWriteTextArgs = z.object({
  path: z.string().min(1),
  content: z.string(),
  createDirs: z.boolean().default(true),
});
export type FsWriteTextArgsType = z.infer<typeof FsWriteTextArgs>;

export async function fsWriteText(
  args: FsWriteTextArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const canonical = await ctx.guard.resolveForWrite(args.path);
  await ensureParentDir(canonical, args.createDirs);
  const targetInfo = await lstat(canonical).catch(() => null);
  if (targetInfo?.isDirectory()) {
    throw new BridgeError("NOT_A_FILE", `目标是目录，无法写入文本: ${canonical}`);
  }
  const snapshot = await ctx.snapshots.backup(canonical);
  const bytesWritten = await writeFileAtomic(canonical, args.content);
  const summaryParts = [tr(`写入 ${canonical}（${bytesWritten} 字节）`, `Wrote ${canonical} (${bytesWritten} bytes)`)];
  if (snapshot) {
    summaryParts.push(
      tr(`原文件已备份到快照 ${snapshot.snapshotPath}`, `Original backed up to snapshot ${snapshot.snapshotPath}`),
    );
  }
  return {
    ok: true,
    summary: summaryParts.join(tr("；", "; ")),
    data: {
      path: canonical,
      bytesWritten,
      snapshotPath: snapshot?.snapshotPath ?? null,
    },
    artifacts: [{ path: canonical, bytes: bytesWritten }],
  };
}
