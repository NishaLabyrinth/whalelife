/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parse } from "yaml";
import { directoryAt, digestFile, isPackageDataPath, validPackagePath, verifyRuntimePath, withRemovalTransaction,
  type OfficialPackageSpec } from "./official-package-files.ts";
import { beginRemoval, pluginRemovalBackups } from "./plugin-removal-recovery.ts";
import { runtimePaths } from "./package-mutable-json.ts";

export { pluginRemovalBackups, recoverPluginRemovals } from "./plugin-removal-recovery.ts";
type RemovalSpec = Pick<OfficialPackageSpec, "directory" | "preserve" | "runtimePaths">;
type ProgramFile = { path: string; size: number; sha256: string };
type ManifestIdentity = { id: string; version: string; repository?: string };
type ProgramTree = { files: ProgramFile[]; directories: string[] };

function validate(spec: RemovalSpec) {
  runtimePaths(spec.runtimePaths);
  if (!/^plugins\/[a-z][a-z0-9-]*(?:\/sub\/[a-z][a-z0-9-]*)*$/.test(spec.directory) ||
      spec.preserve?.some(path => !validPackagePath(path))) throw Error("插件目录或资料保留路径无效。");
}

function parentOf(path: string) { return path.slice(0, Math.max(0, path.lastIndexOf("/"))); }
function errCode(error: unknown) { return (error as NodeJS.ErrnoException).code; }
function message(error: unknown) { return error instanceof Error ? error.message : String(error); }

/** Only inspect content that would leave the live directory. Plugin data may be large or change while running. */
async function scan(root: string, spec: RemovalSpec): Promise<ProgramTree> {
  const files: ProgramFile[] = [], directories: string[] = [];
  async function visit(parent: string) {
    const directory = await directoryAt(root, spec.directory + "/" + parent);
    if (!directory) throw Error("插件目录在核对期间已变化。");
    const names = (await readdir(directory)).sort();
    if (new Set(names.map(n => n.toLowerCase())).size !== names.length) throw Error("插件目录内存在大小写冲突。");
    for (const name of names) {
      const path = parent ? parent + "/" + name : name;
      if (!validPackagePath(path)) throw Error("安装目录内有无法安全备份的文件名。");
      const source = join(directory, name), info = await lstat(source);
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw Error("插件文件使用了链接或特殊文件：" + path);
      if (spec.runtimePaths?.includes(path)) {
        await verifyRuntimePath(source);
        continue;
      }
      if (isPackageDataPath(path, spec.preserve)) continue;
      if (info.isDirectory()) {
        directories.push(path);
        await visit(path);
      } else {
        const digest = await digestFile(source, info.size);
        if (!digest) throw Error("核对期间文件已变化：" + path);
        files.push({path, size:info.size, sha256:digest});
      }
    }
  }
  await visit("");
  return { files, directories };
}

async function inspect(root: string, spec: RemovalSpec) {
  const base = await directoryAt(root, spec.directory);
  if (!base) throw Error("插件目录已不存在，请刷新插件管理。");
  const tree = await scan(root, spec);
  const manifestFile = tree.files.find(f => f.path === "plugin.yaml");
  if (!manifestFile || manifestFile.size > 128 * 1024) throw Error("无法核对本地插件清单。");
  const bytes = await readFile(join(base, "plugin.yaml"));
  if (createHash("sha256").update(bytes).digest("hex") !== manifestFile.sha256) throw Error("插件清单已变化，请重新确认。");
  const manifest = parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
  if (manifest?.id !== spec.directory.split("/").at(-1) || typeof manifest.version !== "string" ||
      (manifest.repository !== undefined && typeof manifest.repository !== "string")) throw Error("本地插件清单身份不匹配。");
  const identity: ManifestIdentity = {id:manifest.id, version:manifest.version,
    ...(manifest.repository === undefined ? {} : {repository:manifest.repository})};
  const childIds: string[] = [], childNames: Record<string,string> = {};
  for (const file of tree.files.filter(f => /^(?:sub\/[a-z][a-z0-9-]*\/)+plugin\.yaml$/.test(f.path))) {
    const id = (spec.directory + "/" + parentOf(file.path)).slice("plugins/".length).replaceAll("/sub/", "/");
    childIds.push(id);
    if (file.size > 128 * 1024 || childIds.length > 256) continue;
    try {
      const bytes = await readFile(join(base,file.path));
      if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) continue;
      const child = parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
      if (child?.id === id.split("/").at(-1) && typeof child.name === "string" && child.name.length <= 120 &&
          child.name.trim() && !/[\u0000-\u001f]/.test(child.name)) childNames[id] = child.name.trim();
    } catch { /* A damaged child is still backed up; its path identifies it in the confirmation. */ }
  }
  const runtimeId = spec.directory.slice("plugins/".length).replaceAll("/sub/", "/");
  const children = new Set<string>();
  for (const file of tree.files) {
    const parts = file.path.split("/");
    let id = runtimeId;
    for (let i = 0; i + 2 < parts.length && parts[i] === "sub" && /^[a-z][a-z0-9-]*$/.test(parts[i + 1]); i += 2) {
      id += "/" + parts[i + 1];
      children.add(id);
    }
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([spec.directory, tree])).digest("hex");
  return { base, tree, preview:{fingerprint, childIds, childNames, programChildIds:[...children], fileCount:tree.files.length, manifest:identity} };
}

export function inspectPluginRemoval(root: string, spec: RemovalSpec) {
  validate(spec);
  return withRemovalTransaction(root, spec.directory, async () => (await inspect(root, spec)).preview);
}

async function pruneEmpty(root: string, directory: string) {
  const parent = await directoryAt(root, parentOf(directory));
  if (!parent) return;
  try { await rmdir(join(parent, basename(directory))); }
  catch (error) { if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(errCode(error) ?? "")) throw error; }
}

/** A complete verified backup exists before the first live file is moved. A failed commit restores the
 * actual originals, including a file that changed during removal. An interrupted process leaves the
 * complete program/ tree and its manifest outside plugin discovery; configuration/data are never moved.
 */
export function applyPluginRemoval(root: string, spec: RemovalSpec, fingerprint: string, commitReceipt: () => Promise<void>) {
  validate(spec);
  return withRemovalTransaction(root, spec.directory, async () => {
    const {base, tree, preview} = await inspect(root, spec);
    if (preview.fingerprint !== fingerprint) throw Error("插件文件已变化，请重新确认卸载。");
    const backups = (await directoryAt(root, pluginRemovalBackups, true))!;
    const target = await mkdtemp(join(backups, basename(spec.directory) + "-"));
    const relative = pluginRemovalBackups + "/" + basename(target);
    const program = join(target, "program"), staged = join(target, "originals");
    const moved: string[] = [];
    let backedUp = false;
    let journal: Awaited<ReturnType<typeof beginRemoval>> | undefined;
    try {
      await mkdir(program);
      await mkdir(staged);
      for (const path of tree.directories) await mkdir(join(program, path));
      for (const file of tree.files) {
        if (!await directoryAt(root, spec.directory + "/" + parentOf(file.path))) throw Error("备份期间程序目录已变化：" + file.path);
        const copy = join(program, file.path);
        await copyFile(join(base, file.path), copy, constants.COPYFILE_EXCL);
        if (await digestFile(copy, file.size, true) !== file.sha256) throw Error("备份校验失败：" + file.path);
      }
      const manifestText = JSON.stringify({format:1, directory:spec.directory, manifest:preview.manifest, fingerprint, ...tree}, null, 2);
      await writeFile(join(target, "manifest.json"), manifestText, {flag:"wx"});
      journal = await beginRemoval(root, spec.directory, target, manifestText);
      backedUp = true;
      // Hide the root manifest first and restore it last if the transaction fails.
      const order = [...tree.files.filter(f => f.path === "plugin.yaml"), ...tree.files.filter(f => f.path !== "plugin.yaml")];
      for (const file of order) {
        const source = join(base, file.path), original = join(staged, file.path);
        if (!await directoryAt(root, spec.directory + "/" + parentOf(file.path)) || await digestFile(source, file.size) !== file.sha256)
          throw Error("卸载期间程序文件已变化：" + file.path);
        await mkdir(dirname(original), {recursive:true});
        await rename(source, original);
        moved.push(file.path);
        if (await digestFile(original, file.size, true) !== file.sha256) throw Error("已移出的文件发生变化：" + file.path);
      }
      const remaining = await scan(root, spec), originalDirs = new Set(tree.directories);
      if (remaining.files.length || remaining.directories.some(path => !originalDirs.has(path)))
        throw Error("卸载期间程序目录新增了文件或子目录，请重新确认。");
      for (const path of [...tree.directories].reverse()) await pruneEmpty(root, spec.directory + "/" + path);
      // Keep this directory's identity through a crash, including when no persistent files exist.
      await journal.ready();
      await commitReceipt();
    } catch (error) {
      if (!backedUp) {
        await rm(target, {recursive:true, force:true}).catch(() => {});
        throw error;
      }
      const failures: string[] = [];
      try {
        await journal!.rollingBack();
        const restored = (await directoryAt(root, spec.directory, true))!;
        for (const path of tree.directories) await directoryAt(restored, path, true);
        for (const path of moved.reverse()) {
          try {
            if (!await directoryAt(root, spec.directory + "/" + parentOf(path))) throw Error("父目录已变化");
            await link(join(staged, path), join(restored, path)); // Never overwrite a concurrent change.
          } catch (restoreError) { failures.push(path + "：" + message(restoreError)); }
        }
      } catch (restoreError) { failures.push(message(restoreError)); }
      if (failures.length) throw Error(message(error) + "；部分文件需从备份恢复：" + relative + "。" + failures.join("、"));
      await journal!.finish();
      await rm(staged, {recursive:true, force:true}).catch(() => {});
      throw Error(message(error) + "；已恢复卸载前的程序，备份在 " + relative);
    }
    // The uninstall has committed. A locked staging file can be cleaned later without invalidating it.
    try { await journal!.finish(); }
    catch { return relative; } // Boot can settle this receipt and its complete backup.
    await rm(staged, {recursive:true, force:true, maxRetries:2}).catch(() => {});
    return relative;
  });
}
