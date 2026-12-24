import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { temporaryDirectory } from "./temporary-directory.ts";
import { Runtime } from "../core/runtime.ts";
import { OfficialPlugins, type PackageRelease } from "../core/official-plugins.ts";
import { officialUpdateEntries } from "../core/official-update-registry.ts";
import { readPackageInstalls, recordCommunityInstalls } from "../core/community-install-receipts.ts";
import {beginUpdateDependencies, recoverUpdateDependencies} from "../core/package-update-journal.ts";
import {installOfficialFiles} from "../core/official-package-files.ts";
import { startWeb } from "../core/web.ts";

const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
async function fixture(t: TestContext, broken = false, required = "1.0.0", parentVersion = "1.0.0") {
  const root = await temporaryDirectory("whale-official-manager-");
  const cache = join(root, ".artifacts/official-packages");
  await mkdir(cache, { recursive: true });
  const create = async (id: string, parentId: string | null, body: string, version = "1.0.0",
    dependencies: Record<string, string> = parentId ? { [parentId]: required } : {}, manifest: {sub?:string[]} = {},
    extraFiles: [string,string][] = []) => {
    const files = [
      ["plugin.yaml", JSON.stringify({ id, name: id, version, description: "fixture", depends: parentId ? [parentId] : [], ...manifest })],
      ["index.ts", body],
      ...extraFiles,
    ].map(([path, code]) => ({ path, bytes: Buffer.from(code) }));
    const header = { format: 1, files: files.map(f => ({ path: f.path, size: f.bytes.length, sha256: hash(f.bytes) })) };
    const packed = gzipSync(Buffer.concat([Buffer.from(JSON.stringify(header) + "\n"), ...files.map(f => f.bytes)]));
    const sha256 = hash(packed);
    await writeFile(join(cache, sha256 + ".wlpkg.gz"), packed);
    const entry = { id, name: id, repository: "https://github.com/testing/" + id, requiredPlugins: Object.keys(dependencies), parentId,
      verifiedReleases: [{ version, hostRange: "0.1.0", platform: process.platform, arch: process.arch, sha256, dependencies }] };
    return { entry, files, packed, inventory: Buffer.from(JSON.stringify(header) + "\n") };
  };
  const createParent = (version: string) => create("surf", null, 'export function apply(ctx){ctx.provide("surf",{ ping(){return true} })}', version);
  const parent = await createParent(parentVersion);
  const child = await create("bilibili", "surf", broken ? 'export function apply(){throw Error("test initialization failure")}' : "export function apply(){}");
  const runtime = new Runtime(root, { info() {}, warn() {}, error() {} } as any);
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  await runtime.scan();
  const manager = new OfficialPlugins(runtime, [parent.entry, child.entry]);
  const get = async (id: string) => (await manager.list()).plugins.find(p => p.id === id)!;
  const apply = async (id: string) => manager.apply(await get(id));
  return { root, runtime, manager, get, apply, create, createParent, parentFiles: parent.files, packages: [parent, child] };
}

test("platform hints list only distinct installable targets and distinguish host version limits", async t => {
  const f = await fixture(t);
  const entry = f.packages[0].entry, local = entry.verifiedReleases[0];
  const plan = async (verifiedReleases: PackageRelease[], community = false) =>
    (await new OfficialPlugins(f.runtime, [{ ...entry, verifiedReleases, community }]).list()).plugins[0];
  const names = new Map([["linux", "Linux"], ["win32", "Windows"], ["darwin", "macOS"]]);
  const arch = process.arch === "arm64" ? "x64" : "arm64";
  const other = [...names.keys()].map(platform => ({ ...local, platform, arch }));
  const blocked = await plan([...other, ...other, { ...local, recognitionOnly: true },
    { ...local, platform: "freebsd", arch, hostRange: "99.0.0" }]);
  assert.equal(blocked.action, null);
  assert.equal(blocked.version, null);
  assert.equal(blocked.reason, "WhaleLife 运行在 " + (names.get(process.platform) ?? process.platform) + " " + process.arch +
    " 上，暂无适用的发行包。已验证平台为 Linux " + arch + "、Windows " + arch + "、macOS " + arch + "。");
  assert.match((await plan([{ ...local, hostRange: "99.0.0" }])).reason, /当前 WhaleLife 版本/);
  assert.doesNotMatch((await plan([{ ...local, recognitionOnly: true }])).reason, /当前 WhaleLife 版本|已验证平台/);
  const wildcard = await plan([{ ...local, platform: "any", arch },
    { ...local, platform: process.platform === "linux" ? "win32" : "linux", arch: "any" }], true);
  assert.match(wildcard.reason, /任意系统 (x64|arm64)、(Linux|Windows)（不限架构）/);
  assert.equal((await plan([...other, local])).action, "install");
});

test("official removal backs up the confirmed local programs and preserves custom data directories across reinstall", async t => {
  const f = await fixture(t);
  const entry = {...f.packages[0].entry, preserve:["media/library"]};
  const manager = new OfficialPlugins(f.runtime, [entry]);
  const dir = join(f.root, "plugins/surf");
  await manager.apply((await manager.list()).plugins[0]);
  await mkdir(join(dir, "media/library"), {recursive:true});
  await writeFile(join(dir, "media/library/picture.png"), "original picture");
  await writeFile(join(dir, "custom.ts"), "first version");
  const first = await manager.uninstallPlan("surf");
  assert.equal(first.action, "uninstall", first.reason);
  assert.ok(first.removalBackup);
  await writeFile(join(dir, "custom.ts"), "revised version");
  await assert.rejects(manager.apply(first));
  assert.equal(await readFile(join(dir, "custom.ts"), "utf8"), "revised version");
  const confirmed = await manager.uninstallPlan("surf");
  assert.notEqual(first.planKey,confirmed.planKey);
  const result = await manager.apply(confirmed);
  assert.ok(result.ok && result.backupPath);
  assert.equal(await readFile(join(f.root, result.backupPath!, "program/custom.ts"), "utf8"), "revised version");
  assert.equal(await readFile(join(dir, "media/library/picture.png"), "utf8"), "original picture");
  assert.equal(f.runtime.records.has("surf"), false);
  const receipt = JSON.parse(await readFile(join(f.root, "config/community-installs.json"), "utf8"));
  assert.ok(!receipt.officialInstalls.some((r: {id:string}) => r.id === "surf"));
  await manager.apply((await manager.list()).plugins[0]);
  assert.equal(f.runtime.records.get("surf")?.status, "active");
  assert.equal(await readFile(join(dir, "media/library/picture.png"), "utf8"), "original picture");
  await assert.rejects(readFile(join(dir, "custom.ts")), {code:"ENOENT"});
});

test("a clean old host can update a manually installed official build using only its published historical inventory", async t => {
  const f = await fixture(t);
  const original = f.packages[0], next = await f.createParent("1.1.0");
  const path = join(f.root, "plugins/surf");
  await mkdir(path, {recursive:true});
  for (const file of original.files) await writeFile(join(path,file.path), file.bytes);
  await unlink(join(f.root, ".artifacts/official-packages", original.entry.verifiedReleases[0].sha256 + ".wlpkg.gz"));
  await f.runtime.scan();
  const historical = { ...original.entry.verifiedReleases[0], recognitionOnly:true, delivery:"inventory",
    sha256:hash(original.inventory), inventoryPath:"market/inventories/" + hash(original.inventory) + ".json",
    sourceCommit:"c".repeat(40), sizeBytes:original.inventory.length, fileCount:original.files.length };
  const target = {...next.entry.verifiedReleases[0], delivery:"github-release", inventorySha256:hash(next.inventory),
    assetUrl:next.entry.repository+"/releases/download/v1.1.0/surf.wlpkg.gz", sizeBytes:next.packed.length};
  const local = [{...original.entry, verifiedReleases:[]}];
  const registry = {schemaVersion:1, plugins:[{...original.entry, verifiedReleases:[target,historical,
    {...historical, version:"0.9.0"}, {...historical, platform:"unused"}]}]};
  const make = (approvals = registry) => new OfficialPlugins(f.runtime, officialUpdateEntries(approvals,local,new AbortController().signal), []);
  let online = false, requests = 0;
  t.mock.method(globalThis,"fetch",async (url: string) => {
    requests++;
    assert.equal(url,"https://raw.githubusercontent.com/iinukami/whalelife/main/"+historical.inventoryPath);
    return online ? new Response(original.inventory) : new Response(null,{status:503});
  });
  const offline = new OfficialPlugins(f.runtime, local, []);
  assert.deepEqual((await offline.list()).recognizedRuntimeIds, []);
  assert.equal(requests, 0);
  const failed = make();
  assert.equal((await failed.list()).incomplete, true);
  await failed.compatibleUpdateVersions(new Set(["surf"]));
  assert.equal(requests, 1);
  online = true;
  const manager = make();
  assert.deepEqual((await manager.list()).recognizedRuntimeIds, ["surf"]);
  assert.equal((await manager.compatibleUpdateVersions(new Set(["surf"]))).get("surf"), "1.1.0");
  const plan = await make().updatePlan("surf","1.1.0");
  assert.equal(plan.action,"update");
  assert.equal(requests, 2);
  const withdrawn = make({schemaVersion:1, plugins:[{...registry.plugins[0], verifiedReleases:[historical]}]});
  await assert.rejects(withdrawn.apply(plan));
  await writeFile(join(path,"extra.ts"),"user program");
  await assert.rejects(make().apply(plan));
  await unlink(join(path,"extra.ts"));
  await writeFile(join(path,"index.ts"),"changed program");
  assert.deepEqual((await make().list()).recognizedRuntimeIds, []);
  await assert.rejects(make().apply(plan));
  await writeFile(join(path,"index.ts"),original.files[1].bytes);
  await writeFile(join(path,"settings.json"),'{"theme":"dark"}');
  await make().apply(plan);
  assert.equal(f.runtime.records.get("surf")?.manifest.version,"1.1.0");
  assert.equal(await readFile(join(path,"settings.json"),"utf8"),'{"theme":"dark"}');
  assert.equal(requests, 2);
});

test("官方旧回执按已审清单补认设置，拒绝计划漂移，失败回退并保留停用状态", async t => {
  const f = await fixture(t), file = "ui/options.json", mutableJson = [file];
  const pack = async (version: string, data: object, code = "export function apply(){}") =>
    f.create("demo", null, code, version, {}, {}, [[file, JSON.stringify(data)], ["fixed.json","{}"]]);
  const old = await pack("1.0.0", {name:"默认", size:1});
  const manager = new OfficialPlugins(f.runtime, [old.entry]);
  await manager.apply((await manager.list()).plugins[0]);
  const prior = (await readPackageInstalls(f.root)).official.get("demo")!;
  assert.equal(prior.mutableJson, undefined);
  const dir = join(f.root,"plugins/demo"), path = join(dir,file);
  const local = '{ "name":"自定义", "size":1 }';
  await writeFile(path, local);
  const next = await pack("1.1.0", {name:"新默认", size:2, mode:"new"});
  const target = {...next.entry.verifiedReleases[0], mutableJson};
  const historical = {...old.entry.verifiedReleases[0], recognitionOnly:true, sha256:hash(old.inventory), mutableJson};
  await writeFile(join(f.root,".artifacts/official-packages",historical.sha256 + ".inventory.json"), old.inventory);
  const updates = (release: PackageRelease, previous: PackageRelease = historical) =>
    new OfficialPlugins(f.runtime, [{...old.entry, verifiedReleases:[release,previous]}]);
  const plan = (m: OfficialPlugins) => m.updatePlan("demo","1.1.0");
  const available = updates(target);
  assert.equal((await plan(updates({...target, mutableJson:[]}))).action, null);
  assert.equal((await plan(updates(target, {...historical, mutableJson:[]}))).action, null);
  const initial = await plan(available);
  assert.equal(initial.action, "update", initial.reason);
  await writeFile(path, '{"name":"再次修改","size":1}');
  await assert.rejects(available.apply(initial), /重新确认|状态已变化/);
  await writeFile(path, local);
  await writeFile(join(dir,"fixed.json"), '{"change":true}');
  assert.equal((await plan(available)).planKey, "");
  await writeFile(join(dir,"fixed.json"), "{}");
  await writeFile(join(dir,"index.ts"), "// local code");
  assert.equal((await plan(available)).planKey, "");
  await writeFile(join(dir,"index.ts"), old.files[1].bytes);
  const incompatible = await pack("1.1.0", {name:{nested:"new"}, size:2});
  const conflicting = updates({...incompatible.entry.verifiedReleases[0], mutableJson});
  const preview = await plan(conflicting);
  assert.equal(preview.action, null);
  assert.match(preview.reason, /冲突.*options\.json/);
  assert.equal(await readFile(path,"utf8"),local);
  const broken = await pack("1.1.0", {name:"new",size:2}, 'export function apply(){throw Error("trial failed")}');
  const trial = updates({...broken.entry.verifiedReleases[0], mutableJson});
  await assert.rejects(trial.apply(await plan(trial)), /trial failed/);
  assert.equal(f.runtime.records.get("demo").status,"active");
  assert.equal(await readFile(path,"utf8"),local);
  assert.deepEqual((await readPackageInstalls(f.root)).official.get("demo"),prior);
  await f.runtime.action("demo","stop");
  await available.apply(await plan(available));
  assert.deepEqual(JSON.parse(await readFile(path,"utf8")), {name:"自定义",size:2,mode:"new"});
  assert.equal(f.runtime.records.get("demo").status,"stopped");
  assert.deepEqual((await readPackageInstalls(f.root)).official.get("demo")?.mutableJson,mutableJson);
  assert.ok((await available.uninstallPlan("demo")).removalBackup, "modified settings require backed-up removal");
});

test("官方运行路径补审旧回执，试运行失败还原原件，停用升级保留运行数据并合并设置", async t => {
  const f = await fixture(t), id = "desktop-test", dir = join(f.root,"plugins",id);
  const runtimePaths = ["desktop/.user-data","desktop/logs","desktop/window.json"];
  const file = "desktop/options.json", mutableJson = [file];
  const pack = (version: string, body = "export function apply(){}") => f.create(id,null,body,version,{},{},[
    ["desktop/page.html",version], [file,version === "1.0.0" ? '{"color":"blue"}' : '{"color":"red","zoom":2}'],
  ]);
  const old = await pack("1.0.0");
  const legacy = new OfficialPlugins(f.runtime,[old.entry]);
  await legacy.apply((await legacy.list()).plugins[0]);
  const initialReceipt = (await readPackageInstalls(f.root)).official.get(id)!;
  assert.equal(initialReceipt.runtimePaths,undefined);
  const window = join(dir,"desktop/window.json"), profile = join(dir,"desktop/.user-data/Default/cache");
  const log = join(dir,"desktop/logs/latest.log"), settings = join(dir,file);
  await mkdir(join(dir,"desktop/.user-data/Default"),{recursive:true});
  await mkdir(join(dir,"desktop/logs"));
  const bytes = Buffer.from([0,255,34,48]);
  await writeFile(profile,bytes);
  await writeFile(window,'{ "x":17 }');
  await writeFile(log,"before");
  await writeFile(settings,'{"color":"gold"}');
  const reviewed = {...old.entry.verifiedReleases[0],runtimePaths,mutableJson};
  const manager = (pkg: typeof old, previous: PackageRelease = reviewed) => new OfficialPlugins(f.runtime,[{
    ...pkg.entry,verifiedReleases:[{...pkg.entry.verifiedReleases[0],runtimePaths,mutableJson},previous],
  }]);
  const broken = await pack("1.1.0",`
    import {writeFileSync} from "node:fs";
    export function apply() {
      writeFileSync(new URL("./desktop/window.json", import.meta.url), "{}");
      writeFileSync(new URL("./desktop/.user-data/Default/cache", import.meta.url), "trial");
      throw Error("failed after rewriting profile");
    }`);
  const trial = manager(broken);
  const blocked = await manager(broken,{...reviewed,runtimePaths:[]}).updatePlan(id,"1.1.0");
  assert.equal(blocked.action,null);
  const plan = await trial.updatePlan(id,"1.1.0");
  assert.equal(plan.action,"update",plan.reason);
  await assert.rejects(trial.apply(plan), /failed after rewriting profile/);
  assert.equal(f.runtime.records.get(id)?.status,"active");
  assert.equal(f.runtime.records.get(id)?.manifest.version,"1.0.0");
  assert.equal(await readFile(window,"utf8"),'{ "x":17 }');
  assert.deepEqual(await readFile(profile),bytes);
  assert.equal(await readFile(settings,"utf8"),'{"color":"gold"}');
  assert.deepEqual((await readPackageInstalls(f.root)).official.get(id),initialReceipt);
  await f.runtime.action(id,"stop");
  const current = manager(await pack("1.1.0"));
  const update = await current.updatePlan(id,"1.1.0");
  assert.equal(update.action,"update",update.reason);
  await writeFile(log,"latest");
  await current.apply(update);
  assert.equal(f.runtime.records.get(id)?.status,"stopped");
  assert.equal(f.runtime.pluginState.enabled(id),false);
  assert.deepEqual(JSON.parse(await readFile(settings,"utf8")),{color:"gold",zoom:2});
  assert.equal(await readFile(window,"utf8"),'{ "x":17 }');
  assert.deepEqual(await readFile(profile),bytes);
  assert.equal(await readFile(log,"utf8"),"latest");
  assert.equal(await readFile(join(dir,"desktop/page.html"),"utf8"),"1.1.0");
  assert.deepEqual((await readPackageInstalls(f.root)).official.get(id)?.runtimePaths,runtimePaths);
  assert.ok((await current.list()).recognizedRuntimeIds.includes(id));
  const removal = await current.uninstallPlan(id);
  assert.ok(removal.removalBackup,"edited JSON still needs a program backup");
  const {backupPath} = await current.apply(removal);
  assert.ok(backupPath);
  assert.deepEqual(JSON.parse(await readFile(join(f.root,backupPath,"program",file),"utf8")),{color:"gold",zoom:2});
  await assert.rejects(readFile(join(f.root,backupPath,"program/desktop/window.json")),{code:"ENOENT"});
  assert.equal(await readFile(window,"utf8"),'{ "x":17 }');
  assert.deepEqual(await readFile(profile),bytes);
  await current.apply((await current.list()).plugins[0]);
  assert.equal(f.runtime.records.get(id)?.status,"active");
  assert.equal(await readFile(log,"utf8"),"latest");
  assert.deepEqual(await readFile(profile),bytes);
});

test("官方运行路径不能抢占新旧发行包中的程序文件，预览即阻止切换", async t => {
  const f = await fixture(t), id = "viewer", dir = join(f.root,"plugins",id);
  const pack = (version: string, path: string) => f.create(id,null,"export function apply(){}",version,{},{},[[path,version]]);
  const old = await pack("1.0.0","desktop/resources/app.html");
  const manager = new OfficialPlugins(f.runtime,[old.entry]);
  await manager.apply((await manager.list()).plugins[0]);
  const next = await pack("1.1.0","shots/program.html");
  const preview = (before: string[], after: string[]) => new OfficialPlugins(f.runtime,[{
    ...next.entry, verifiedReleases:[{...next.entry.verifiedReleases[0],runtimePaths:after},
      {...old.entry.verifiedReleases[0],runtimePaths:before}],
  }]).updatePlan(id,"1.1.0");
  assert.equal((await preview([],[])).action,"update");
  assert.equal((await preview([],["desktop/resources"])).action,null);
  assert.equal((await preview([],["desktop/resources/app.html/logs"])).action,null);
  assert.equal((await preview([],["Desktop/logs"])).action,null);
  const conflicting = new OfficialPlugins(f.runtime,[{...old.entry,
    verifiedReleases:[{...old.entry.verifiedReleases[0],runtimePaths:["desktop/resources"]}]}]);
  const removal = await conflicting.uninstallPlan(id);
  assert.equal(removal.action,null,"a conflicting review must not omit program files from the removal backup");
  assert.match(removal.reason,/运行数据路径.*冲突/);
  await mkdir(join(dir,"shots"));
  await writeFile(join(dir,"shots/local.png"),"snapshot");
  const blocked = await preview(["shots"],[]);
  assert.equal(blocked.action,null);
  assert.equal(blocked.planKey,"");
  assert.equal(await readFile(join(dir,"shots/local.png"),"utf8"),"snapshot");
  assert.equal(await readFile(join(dir,"desktop/resources/app.html"),"utf8"),"1.0.0");
  assert.equal(f.runtime.records.get(id)?.status,"active");
});

test("confirmed update previews missing dependencies, serializes concurrent requests and keeps a stopped target stopped", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  await f.runtime.action("surf", "stop");
  const lib = await f.create("library", null, "export function apply(){}");
  const next = await f.create("surf", null, "export function apply(){}", "1.1.0", {library:"1.0.0"});
  next.entry.verifiedReleases.push(f.packages[0].entry.verifiedReleases[0]);
  const manager = new OfficialPlugins(f.runtime, [lib.entry, next.entry]);
  const plan = await manager.updatePlan("surf", "1.1.0");
  assert.equal(plan.action, "update");
  assert.deepEqual(plan.steps.map(s => [s.action,s.id]), [["install","library"],["update","surf"]]);
  assert.equal(f.runtime.records.has("library"), false);
  const data = join(f.root, "plugins/surf/data");
  await mkdir(data);
  await writeFile(join(data, "photo"), "photo and tags");
  const results = await Promise.allSettled([manager.apply(plan), manager.apply(plan)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(f.runtime.records.get("library").status, "active");
  assert.equal(f.runtime.records.get("surf").manifest.version, "1.1.0");
  assert.equal(f.runtime.records.get("surf").status, "stopped");
  assert.equal(f.runtime.pluginState.enabled("surf"), false);
  assert.equal(await readFile(join(data, "photo"), "utf8"), "photo and tags");
  assert.equal((await manager.updatePlan("surf", "1.0.0")).planKey, "");
});

test("failed update restores old program and data, unwinds new dependencies, and restores prior dependency state", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const original = f.packages[0], lib = await f.create("library", null, "export function apply(){}");
  const next = await f.create("surf", null, `export async function apply(ctx) {
    await ctx.config.save("history", {migration:"new schema"});
    throw Error("upgrade activation failed");
  }`, "1.1.0", {library:"1.0.0"});
  next.entry.verifiedReleases.push(original.entry.verifiedReleases[0]);
  const manager = new OfficialPlugins(f.runtime, [next.entry, lib.entry]);
  const data = join(f.root, "plugins/surf/data");
  await mkdir(data);
  await writeFile(join(data, "history"), "old history");
  for (const dependency of ["install", "enable", "reuse"]) {
    if (dependency === "enable") {
      await manager.apply((await manager.list()).plugins.find(p => p.id === "library")!);
      await f.runtime.action("library", "stop");
    } else if (dependency === "reuse") await f.runtime.action("library", "start");
    const plan = await manager.updatePlan("surf","1.1.0");
    assert.equal(plan.steps[0].action, dependency);
    await assert.rejects(manager.apply(plan), (error: any) =>
      /upgrade activation failed/.test(error.message) && !error.message.includes("未能自动撤回") && error.rolledBack.length > 0);
    assert.equal(await readFile(join(data,"history"), "utf8"), "old history");
    assert.equal(f.runtime.records.get("surf").manifest.version, "1.0.0");
    assert.equal(f.runtime.records.get("surf").status, "active");
    assert.deepEqual(await readFile(join(f.root,"plugins/surf/index.ts")), original.files[1].bytes);
    assert.equal(f.runtime.records.get("library")?.status, {install:undefined, enable:"stopped", reuse:"active"}[dependency]);
  }
});

test("an update that removes a live service restores its provider and downstream consumers", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const consumer = join(f.root, "plugins", "service-user");
  await mkdir(consumer);
  await writeFile(join(consumer, "plugin.yaml"), JSON.stringify({
    id:"service-user", name:"服务使用者", version:"1.0.0", description:"fixture", depends:["surf"],
  }));
  await writeFile(join(consumer, "index.ts"), "export function apply(){}");
  assert.equal((await f.runtime.loadPath("service-user")).status, "active");
  const next = await f.create("surf", null, "export function apply(){}", "1.1.0");
  next.entry.verifiedReleases.push(f.packages[0].entry.verifiedReleases[0]);
  const manager = new OfficialPlugins(f.runtime, [next.entry]);
  await assert.rejects(manager.apply(await manager.updatePlan("surf","1.1.0")), /无法恢复更新前运行的插件：service-user/);
  assert.equal(f.runtime.records.get("surf").manifest.version,"1.0.0");
  assert.equal(f.runtime.records.get("surf").status,"active");
  assert.equal(f.runtime.records.get("service-user").status,"active");
});

test("a new parent cannot hide an already installed disabled independent child", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const child = join(f.root,"plugins/surf/sub/manual");
  await mkdir(child,{recursive:true});
  await writeFile(join(child,"plugin.yaml"), JSON.stringify({id:"manual",name:"独立子插件",version:"1.0.0",description:"fixture"}));
  await writeFile(join(child,"index.ts"), "export function apply(){}");
  await f.runtime.pluginState.setEnabled("surf/manual",false);
  assert.equal((await f.runtime.loadPath("surf/manual")).status, "stopped");
  const next = await f.create("surf",null,"export function apply(){}", "1.1.0", {}, {sub:[]});
  next.entry.verifiedReleases.push(f.packages[0].entry.verifiedReleases[0]);
  const manager = new OfficialPlugins(f.runtime,[next.entry]);
  await assert.rejects(manager.apply(await manager.updatePlan("surf","1.1.0")), /无法继续加载已安装的独立子插件/);
  assert.equal(f.runtime.records.get("surf").manifest.version, "1.0.0");
  assert.equal(f.runtime.records.get("surf/manual").status, "stopped");
  assert.equal(await readFile(join(child,"index.ts"),"utf8"), "export function apply(){}");
});

test("an official update distinguishes bundled file ownership from conditional child registration", async t => {
  const childId = "surf/bridge";
  const plugin = "export function apply(){}";
  const bridge: [string,string][] = [
    ["sub/bridge/plugin.yaml", JSON.stringify({id:"bridge",name:"bridge",version:"1.0.0",description:"fixture"})],
    ["sub/bridge/index.ts", plugin],
  ];
  const excluded = {sub:[]}, declared = {sub:["bridge"]};
  const broken: [string,string][] = [bridge[0], ["sub/bridge/index.ts", 'export function apply(){throw Error("invalid bridge")}']];
  for (const scenario of [
    {name:"unused legacy bridge", manifest:excluded, files:bridge, success:true},
    {name:"required child", manifest:excluded, files:bridge, required:true},
    {name:"previously active", manifest:excluded, files:bridge, oldStatus:"active"},
    {name:"previously disabled", manifest:excluded, files:bridge, oldStatus:"stopped"},
    {name:"explicitly declared", manifest:declared, files:[]},
    {name:"auto-discovered", manifest:{}, files:[]},
    {name:"failed activation", manifest:declared, files:broken},
  ]) await t.test(scenario.name, async t => {
    const f = await fixture(t);
    const before = await f.create("surf", null, plugin, "1.0.0", {}, scenario.oldStatus ? declared : excluded, bridge);
    const original = {...before.entry.verifiedReleases[0], bundledPluginIds:[childId]};
    const offline = new OfficialPlugins(f.runtime, [{...before.entry, verifiedReleases:[original]}]);
    if (scenario.oldStatus === "stopped") await f.runtime.pluginState.setEnabled(childId, false);
    await offline.apply((await offline.list()).plugins[0]);
    assert.equal(f.runtime.records.get(childId)?.status, scenario.oldStatus);

    const after = await f.create("surf", null, plugin, "1.1.0", {}, scenario.manifest, scenario.files);
    const target = {...after.entry.verifiedReleases[0], bundledPluginIds:[childId],
      conditionalBundledPluginIds:scenario.required ? undefined : [childId]};
    const manager = new OfficialPlugins(f.runtime, [{...after.entry, verifiedReleases:[target, original]}]);
    const plan = await manager.updatePlan("surf", "1.1.0");
    assert.equal(plan.action,"update");
    if (scenario.success) {
      target.conditionalBundledPluginIds = [];
      await assert.rejects(manager.apply(plan), /状态已变化/);
      target.conditionalBundledPluginIds = [childId];
      await manager.apply(plan);
      assert.equal(f.runtime.records.get("surf").manifest.version, "1.1.0");
      assert.equal(f.runtime.records.has(childId), false);
      const childPath = join(f.root,"plugins/surf/sub/bridge/index.ts");
      assert.equal(await readFile(childPath,"utf8"), plugin);
      await manager.apply((await manager.list()).plugins[0]);
      await assert.rejects(readFile(childPath), {code:"ENOENT"});
    } else {
      await assert.rejects(manager.apply(plan), /子插件未就绪：surf\/bridge/);
      assert.equal(f.runtime.records.get("surf").manifest.version, "1.0.0");
      assert.equal(f.runtime.records.get("surf").status, "active");
      assert.equal(f.runtime.records.get(childId)?.status, scenario.oldStatus);
    }
  });
});

test("a restarted host can recognize and uninstall an approved version newer than its offline catalog", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const next = await f.create("surf",null,"export function apply(){}", "1.1.0");
  next.entry.verifiedReleases.push(f.packages[0].entry.verifiedReleases[0]);
  const online = new OfficialPlugins(f.runtime,[next.entry]);
  await online.apply(await online.updatePlan("surf","1.1.0"));
  await f.runtime.bus.stop();
  const runtime = new Runtime(f.root, { info(){}, warn(){}, error(){} } as any);
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  await runtime.scan();
  const offline = new OfficialPlugins(runtime,[f.packages[0].entry]);
  const before = await offline.list();
  assert.deepEqual(before.recognizedRuntimeIds, ["surf"]);
  assert.equal(before.plugins[0].installedVersion,"1.1.0");
  const script = join(f.root,"plugins/surf/index.ts");
  const original = await readFile(script);
  await writeFile(script,"// user edited");
  assert.deepEqual((await offline.list()).recognizedRuntimeIds, []);
  await assert.rejects(offline.apply(before.plugins[0]));
  await writeFile(script,original);
  await offline.apply((await offline.list()).plugins[0]);
  const fresh = (await offline.list()).plugins[0];
  assert.equal(fresh.installed,false);
  assert.equal(fresh.version,"1.0.0");
});

test("restart undoes interrupted dependency changes but keeps committed or newly shared dependencies", async t => {
  for (const mode of ["uncommitted", "partial", "committed", "new-consumer"]) {
    const f = await fixture(t);
    await f.apply("surf");
    const old = await f.create("old-library",null,"export function apply(){}");
    const fresh = await f.create("new-library",null,"export function apply(){}");
    const manager = new OfficialPlugins(f.runtime,[old.entry]);
    await manager.apply((await manager.list()).plugins[0]);
    await f.runtime.action("old-library","stop");
    const id = randomUUID(), sha = "d".repeat(64);
    const first = {id:"old-library", action:"enable" as const, enabled:false, mayRemove:false, bundled:[], dependencies:[],
      files:{directory:"plugins/old-library",sha256:old.entry.verifiedReleases[0].sha256}};
    const second = {id:"new-library", action:"install" as const, enabled:true, mayRemove:true, bundled:[], dependencies:[],
      files:{directory:"plugins/new-library",sha256:fresh.entry.verifiedReleases[0].sha256}};
    const journal = await beginUpdateDependencies(f.root,id,"surf",sha,[first,second]);
    await journal!.start(first.id);
    await f.runtime.pluginState.setEnabled(first.id,true);
    await journal!.start(second.id);
    await installOfficialFiles(f.root,second.files);
    if (mode === "partial") await unlink(join(f.root,second.files.directory,"plugin.yaml"));
    await mkdir(join(f.root,second.files.directory,"data"));
    await writeFile(join(f.root,second.files.directory,"data/mine"), "mine");
    if (mode === "new-consumer") {
      const third = await f.create("new-consumer",null,"export function apply(){}");
      await installOfficialFiles(f.root,{directory:"plugins/new-consumer",sha256:third.entry.verifiedReleases[0].sha256});
    } else {
      // A stale successful operation can have exactly the same SHA, but not this transaction ID.
      await recordCommunityInstalls(f.root,[],[{id:"surf",name:"surf",version:"1.1.0",sha256:sha,
        transactionId:mode === "committed" ? id : randomUUID(), repository:f.packages[0].entry.repository, platform:process.platform,
        arch:process.arch,dependencies:[],bundledPluginIds:[],preserve:[]}]);
    }
    await f.runtime.bus.stop();
    const restarted = new Runtime(f.root, {info(){},warn(){},error(){}} as any);
    t.after(() => restarted.bus.stop());
    await restarted.bus.start();
    await recoverUpdateDependencies(restarted);
    await restarted.scan();
    assert.equal(restarted.pluginState.enabled(first.id),mode === "committed");
    assert.equal(restarted.records.has(second.id),mode === "committed" || mode === "new-consumer");
    assert.equal(await readFile(join(f.root,second.files.directory,"data/mine"),"utf8"), "mine");
    assert.equal((await readdir(join(f.root,".artifacts/official-packages"))).some(n => n.includes("dependencies-")),false);
  }
});

test("update rejects incompatible and changed dependencies, locally edited files and stale plans", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const lib = await f.create("library", null, "export function apply(){}");
  const next = await f.create("surf", null, "export function apply(){}", "1.1.0", {library:"1.0.0"});
  next.entry.verifiedReleases.push(f.packages[0].entry.verifiedReleases[0]);
  const consumer = await f.create("consumer", null, "export function apply(){}", "1.0.0", {surf:"1.0.0"});
  const manager = new OfficialPlugins(f.runtime, [next.entry, lib.entry, consumer.entry]);
  const fresh = await manager.updatePlan("surf", "1.1.0");
  await manager.apply((await manager.list()).plugins.find(p => p.id === "library")!);
  await assert.rejects(manager.apply(fresh), /状态已变化/);
  next.entry.verifiedReleases[0].dependencies.library = "2.0.0";
  assert.match((await manager.updatePlan("surf","1.1.0")).reason,/先升级library/);
  next.entry.verifiedReleases[0].dependencies.library = "1.0.0";
  const toggleConsumer = async () => manager.apply((await manager.list()).plugins.find(p => p.id === "consumer")!);
  await toggleConsumer();
  const reverse = await manager.updatePlan("surf","1.1.0");
  assert.equal(reverse.planKey, "");
  assert.match(reverse.reason,/consumer.*依赖/);
  await toggleConsumer();
  const valid = await manager.updatePlan("surf","1.1.0");
  const script = join(f.root, "plugins/surf/index.ts");
  await writeFile(script, "// changed locally");
  await assert.rejects(manager.apply(valid));
  assert.equal(await readFile(script,"utf8"), "// changed locally");
  assert.equal(f.runtime.records.get("surf").manifest.version, "1.0.0");
});

test("停用的社区插件仍保护其经审核的必需插件，重读安装记录不依赖在线目录", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const dir = join(f.root, "plugins", "sample");
  await mkdir(dir);
  await writeFile(join(dir, "plugin.yaml"), JSON.stringify({id:"sample", name:"示例", version:"1.0.0", description:"测试"}));
  await f.runtime.pluginState.setEnabled("sample", false);
  assert.equal((await f.runtime.loadPath("sample")).status, "stopped");
  await recordCommunityInstalls(f.root, [{id:"sample", name:"示例", version:"1.0.0", sha256:"a".repeat(64), dependencies:["surf"]}]);
  const plan = await f.get("surf");
  assert.equal(plan.action, null);
  assert.match(plan.reason, /请先卸载依赖它的插件：示例/);
});

async function isolatedManager(root: string, plugins: unknown[], installedBuilds: unknown[] = [], version = "0.1.0") {
  const core = join(root, "core"), market = join(root, "market");
  await mkdir(core);
  await mkdir(join(market, "inventories"), { recursive: true });
  for (const file of ["cache-advice.ts", "channel-history.ts", "channel-receipts.ts", "community-install-receipts.ts", "diagnostics.ts", "download-sources.ts", "instance-directory.ts", "log-output.ts", "logger.ts", "memory.ts", "model-config.ts", "model-connection.ts", "model-context.ts", "model-http.ts", "model-usage.ts", "network-proxy.ts", "official-package-download.ts", "official-package-files.ts", "official-plugins.ts", "optional-services.ts", "package-host-range.ts", "package-mutable-json.ts", "package-update-journal.ts", "plugin-api.ts", "plugin-compatibility.ts", "plugin-events.ts", "plugin-http-bridge.ts", "plugin-process.ts", "plugin-removal-files.ts", "plugin-removal-recovery.ts", "plugin-replacement-recovery.ts", "plugin-rpc.ts", "plugin-state.ts", "provenance.ts", "reasoning-compatibility.ts", "runtime.ts", "sender-profile.ts", "session-background.ts", "storage-errors.ts", "time.ts", "web-errors.ts"]) {
    await copyFile(new URL("../core/" + file, import.meta.url), join(core, file));
  }
  await writeFile(join(market, "official-releases.json"), JSON.stringify({ plugins, installedBuilds }));
  await writeFile(join(market, "catalog.json"), JSON.stringify({ official: [], community: [] }));
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module", version }));
  return (await import(pathToFileURL(join(core, "official-plugins.ts")).href)).OfficialPlugins as typeof OfficialPlugins;
}

test("an empty cache downloads only on confirmation and verifies every dependency before activating any", async t => {
  const f = await fixture(t);
  const cache = join(f.root, ".artifacts/official-packages");
  const assets = new Map<string, Buffer>();
  const entries = [];
  for (const { entry, packed, inventory } of f.packages) {
    const release = entry.verifiedReleases[0];
    await unlink(join(cache, release.sha256 + ".wlpkg.gz"));
    const repository = "https://github.com/example/" + entry.id;
    const assetUrl = repository + "/releases/download/v1.0.0/package.wlpkg.gz";
    assets.set(assetUrl, packed);
    entries.push({ ...entry, repository, verifiedReleases: [{ ...release, assetUrl, sizeBytes: packed.length, inventorySha256: hash(inventory) }] });
  }
  const LocalManager = await isolatedManager(f.root, entries);
  for (const { inventory } of f.packages)
    await writeFile(join(f.root, "market/inventories", hash(inventory) + ".json"), inventory);
  const manager = new LocalManager(f.runtime);
  const plan = async () => (await manager.list()).plugins.find(p => p.id === "bilibili")!;
  const requests: string[] = [];
  let corrupt = true;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const bytes = Buffer.from(assets.get(url.href)!);
    if (url.pathname.includes("/bilibili/") && corrupt) bytes[0] ^= 1;
    requests.push(url.href);
    return new Response(new Uint8Array(bytes));
  });
  const first = await plan();
  assert.equal(first.action, "install");
  assert.deepEqual(first.steps.map(s => s.action), ["install", "install"]);
  assert.equal(requests.length, 0);
  assert.deepEqual(await readdir(cache), []);
  await assert.rejects(manager.apply(first), (err: any) => /bilibili.*下载并校验.*SHA-256/.test(err.message) && err.rolledBack.length === 0);
  assert.deepEqual(requests, [...assets.keys()]);
  assert.equal(f.runtime.records.size, 0);
  assert.deepEqual(await readdir(cache), [entries[0].verifiedReleases[0].sha256 + ".wlpkg.gz"]);
  const parentPlan = (await manager.list()).plugins.find(p => p.id === "surf")!;
  await manager.apply(parentPlan);
  await f.runtime.action("surf", "stop");
  const retry = await plan();
  assert.deepEqual(retry.steps.map(s => s.action), ["enable", "install"]);
  await assert.rejects(manager.apply(retry), /SHA-256/);
  assert.equal(f.runtime.pluginState.enabled("surf"), false);
  corrupt = false;
  await manager.apply(retry);
  assert.deepEqual((await manager.list()).recognizedRuntimeIds.sort(), ["surf", "surf/bilibili"]);
  assert.equal(f.runtime.records.get("surf/bilibili").status, "active");
  assert.equal(requests.filter(url => url.includes("/surf/")).length, 1);
  for (const file of await readdir(cache)) await unlink(join(cache, file));
  const downloadsBefore = requests.length;
  await manager.apply(await plan());
  assert.equal(f.runtime.records.get("surf").status, "active");
  assert.equal(requests.length, downloadsBefore);
});

test("install previews missing dependencies, rejects stale plans, and uninstalls only the selected child", async t => {
  const f = await fixture(t);
  const first = await f.get("bilibili");
  assert.equal(first.runtimeId, "surf/bilibili");
  assert.equal(first.recognized, false);
  assert.equal((await f.get("surf")).runtimeId, "surf");
  assert.deepEqual(first.steps.map(s => [s.action, s.id]), [["install","surf"], ["install","bilibili"]]);
  await f.apply("surf");
  await assert.rejects(f.manager.apply(first), /刷新/);
  await f.runtime.action("surf", "stop");
  const plan = await f.get("bilibili");
  assert.deepEqual(plan.steps.map(s => s.action), ["enable","install"]);
  assert.equal(f.runtime.pluginState.enabled("surf"), false);
  await f.manager.apply(plan);
  await f.runtime.action("surf/bilibili", "stop");
  const parent = await f.get("surf");
  assert.match(parent.reason, /依赖.*bilibili/);
  assert.equal(parent.recognized, true);
  assert.equal((await f.get("bilibili")).recognized, true);
  assert.deepEqual((await f.manager.list()).recognizedRuntimeIds.sort(), ["surf", "surf/bilibili"]);
  await f.apply("bilibili");
  assert.equal(f.runtime.records.get("surf").status, "active");
  assert.equal(f.runtime.records.has("surf/bilibili"), false);
  await f.apply("surf");
});

test("official children install the latest compatible parent and reuse an intact installed release above their floor", async t => {
  const f = await fixture(t, false, "0.22.0", "0.22.0");
  const releases = f.packages[0].entry.verifiedReleases;
  const next = (await f.createParent("0.23.0")).entry.verifiedReleases[0];
  releases.push(next);
  const plan = () => f.get("bilibili");
  releases.push((await f.createParent("0.9.0")).entry.verifiedReleases[0]);
  releases.push((await f.createParent("2.0.0-rc.1")).entry.verifiedReleases[0]);
  const fresh = await plan();
  assert.deepEqual(fresh.steps.map(s => [s.action, s.version]), [["install", "0.23.0"], ["install", "1.0.0"]]);
  await f.apply("surf");
  await assert.rejects(f.manager.apply(fresh), /刷新/);
  const later = (await f.createParent("1.0.0")).entry.verifiedReleases[0];
  releases.push(later);
  assert.deepEqual((await plan()).steps.map(s => [s.action, s.version]), [["reuse", "0.23.0"], ["install", "1.0.0"]]);
  await f.runtime.action("surf", "stop");
  const stopped = await plan();
  assert.equal(stopped.steps[0].action, "enable");
  await f.manager.apply(stopped);
  assert.equal(f.runtime.records.get("surf/bilibili")?.status, "active");
  await f.apply("bilibili");
  next.hostRange = "0.2.0";
  assert.equal((await plan()).action, null);
  next.hostRange = "0.1.0";
  await f.apply("surf");
  assert.equal((await plan()).steps[0].version, "1.0.0");
  later.hostRange = "0.2.0";
  assert.equal((await plan()).steps[0].version, "0.23.0");
  await f.apply("surf");
  await writeFile(join(f.root, "plugins/surf/index.ts"), "// locally changed");
  assert.equal((await plan()).action, null);
});

test("host 0.1.1 installs and reuses the 0.1.0 registry's parent without selecting a future or capped build", async t => {
  const f = await fixture(t, false, "0.22.0", "0.23.0");
  const [parent, child] = f.packages.map(p => p.entry);
  for (const [version, hostRange] of [["0.24.0", "0.1.2"], ["0.25.0", ">=0.1.0 <0.1.1"]]) {
    const build = (await f.createParent(version)).entry.verifiedReleases[0];
    parent.verifiedReleases.push({ ...build, hostRange });
  }
  const LocalManager = await isolatedManager(f.root, [parent, child], [], "0.1.1");
  const manager = new LocalManager(f.runtime);
  const plan = async (id: string) => (await manager.list()).plugins.find(p => p.id === id)!;
  assert.deepEqual((await plan("bilibili")).steps.map(s => s.version), ["0.23.0", "1.0.0"]);
  await manager.apply(await plan("surf"));
  const reuse = await plan("bilibili");
  assert.deepEqual(reuse.steps.map(s => [s.action, s.version]), [["reuse", "0.23.0"], ["install", "1.0.0"]]);
  await manager.apply(reuse);
  assert.equal(f.runtime.records.get("surf/bilibili")?.status, "active");
});

test("an official parent upgrade uses the current review of the installed community child, including old receipts", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const next = await f.createParent("1.1.0");
  next.entry.verifiedReleases.push(f.packages[0].entry.verifiedReleases[0]);
  const child = await f.create("wave","surf","export function apply(){}");
  const id = "surf/wave", dir = join(f.root,"plugins/surf/sub/wave");
  await mkdir(dir,{recursive:true});
  for (const file of child.files) await writeFile(join(dir,file.path),file.bytes);
  await f.runtime.pluginState.setEnabled(id,false);
  assert.equal((await f.runtime.loadPath(id)).status,"stopped");
  const release: PackageRelease = {...child.entry.verifiedReleases[0],parentCompatibility:"minimum"};
  const repository = child.entry.repository;
  const receipt = {id,name:"Wave",version:release.version,sha256:release.sha256,repository,dependencies:["surf"]};
  const manager = (reviews: PackageRelease[], repo = repository) =>
    OfficialPlugins.forUpdate(f.runtime,[next.entry],[{id,repository:repo,verifiedReleases:reviews}]);
  const plan = (store: OfficialPlugins) => store.updatePlan("surf","1.1.0");
  await recordCommunityInstalls(f.root,[{...receipt,dependencyVersions:{surf:"1.0.0"}}]);
  assert.equal((await plan(manager([]))).planKey,"");
  for (const other of [
    {...release,parentCompatibility:undefined}, {...release,sha256:"f".repeat(64)}, {...release,version:"1.0.1"},
    {...release,dependencies:{surf:"0.9.0"}}, {...release,platform:"wrong"}, {...release,hostRange:"99.0.0"}
  ]) assert.equal((await plan(manager([other]))).planKey,"");
  assert.equal((await plan(manager([release],"https://github.com/testing/another-fork"))).planKey,"");
  const store = manager([release]);
  const beforeWithdrawal = await plan(store);
  assert.equal(beforeWithdrawal.action,"update");
  await assert.rejects(manager([]).apply(beforeWithdrawal));
  assert.equal(f.runtime.records.get("surf")?.manifest.version,"1.0.0");
  // The earliest receipts named dependencies without saving their versions.
  await recordCommunityInstalls(f.root,[receipt]);
  assert.equal((await plan(manager([]))).planKey,"");
  assert.equal((await store.compatibleUpdateVersions(new Set(["surf"]))).get("surf"),"1.1.0");
  const allowed = await plan(store);
  assert.equal(allowed.action,"update",allowed.reason);
  await store.apply(allowed);
  assert.equal(f.runtime.records.get("surf")?.manifest.version,"1.1.0");
  assert.equal(f.runtime.records.get(id)?.status,"stopped");
});

test("a shared official parent satisfies the child's floor and other consumers' exact pins in either dependency order", async t => {
  const f = await fixture(t, false, "0.22.0", "0.22.0");
  const [parent, child] = f.packages.map(p => p.entry);
  parent.verifiedReleases.push((await f.createParent("0.23.0")).entry.verifiedReleases[0]);
  // The community manager presents official children under their full runtime IDs.
  const childId = "surf/bilibili";
  const flatChild = { ...child, id: childId, parentId: null };
  const pinned: Record<string, string> = { surf: "0.22.0", [childId]: "1.0.0" };
  const consumer = { ...parent, id: "consumer", community: true, requiredPlugins: [childId, "surf"],
    verifiedReleases: [{ ...parent.verifiedReleases[0], dependencies: pinned }] };
  const manager = new OfficialPlugins(f.runtime, [parent, flatChild, consumer], [], [], {
    async available() {}, async verify() {},
  });
  const plan = async () => (await manager.list()).plugins.find(p => p.id === "consumer")!;
  for (const order of [[childId, "surf"], ["surf", childId]]) {
    consumer.requiredPlugins = order;
    assert.deepEqual((await plan()).steps.map(s => [s.id, s.version]), [["surf", "0.22.0"], [childId, "1.0.0"], ["consumer", "0.22.0"]]);
  }
  pinned.surf = "0.21.0";
  parent.verifiedReleases.push((await f.createParent("0.21.0")).entry.verifiedReleases[0]);
  assert.equal((await plan()).action, null);
  delete pinned.surf;
  consumer.requiredPlugins = [childId];
  assert.equal((await plan()).steps[0].version, "0.23.0");
});

test("one-click updates respect an official child's parent floor in either direction", async t => {
  const f = await fixture(t, false, "1.0.0", "1.0.1");
  await f.apply("bilibili");
  const parent = (await f.createParent("1.1.0")).entry;
  parent.verifiedReleases.push(f.packages[0].entry.verifiedReleases[0]);
  // Updating the parent must respect the installed child's receipt even with no child catalog entry.
  const parentManager = new OfficialPlugins(f.runtime, [parent]);
  assert.equal((await parentManager.compatibleUpdateVersions(new Set(["surf"]))).get("surf"), "1.1.0");
  const upgrade = await parentManager.updatePlan("surf", "1.1.0");
  assert.deepEqual(upgrade.steps.map(s => [s.action, s.id]), [["update", "surf"]]);
  await parentManager.apply(upgrade);
  assert.equal(f.runtime.records.get("surf").manifest.version, "1.1.0");
  assert.equal(f.runtime.records.get("surf/bilibili").status, "active");

  const child = (await f.create("bilibili", "surf", "export function apply(){}", "1.1.0")).entry;
  child.verifiedReleases.push(f.packages[1].entry.verifiedReleases[0]);
  const manager = new OfficialPlugins(f.runtime, [parent, child]);
  const plan = await manager.updatePlan("bilibili", "1.1.0");
  assert.deepEqual(plan.steps.map(s => [s.action, s.id, s.version]),
    [["reuse", "surf", "1.1.0"], ["update", "bilibili", "1.1.0"]]);
  await manager.apply(plan);
  assert.equal(f.runtime.records.get("surf/bilibili").manifest.version, "1.1.0");
});

test("update notices evaluate the same host-specific build as confirmation", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const lib = (await f.create("library", null, "export function apply(){}")).entry;
  const next = (await f.create("surf", null, "export function apply(){}", "1.1.0", {library:"1.0.0"})).entry;
  const fallback = next.verifiedReleases[0];
  const preferred = {...fallback, hostRange:"0.1.1", dependencies:{library:"2.0.0"}};
  next.verifiedReleases.push(preferred, f.packages[0].entry.verifiedReleases[0]);
  const manager = new OfficialPlugins(f.runtime, [next, lib]);
  const version = async () => (await manager.compatibleUpdateVersions(new Set(["surf"]))).get("surf");
  assert.equal((await manager.updatePlan("surf", "1.1.0")).action, null);
  assert.notEqual(await version(), "1.1.0");
  preferred.dependencies.library = "1.0.0";
  assert.equal((await manager.updatePlan("surf", "1.1.0")).action, "update");
  assert.equal(await version(), "1.1.0");
});

test("offline receipts retain host bounds and legacy receipts need verified compatibility to reuse a dependency", async t => {
  const f = await fixture(t);
  const [parent, child] = f.packages.map(p => p.entry);
  parent.verifiedReleases[0].hostRange = ">=0.1.0 <0.2.0";
  await f.apply("surf");
  const entries = [{...parent, verifiedReleases: []}, child];
  const FutureHost = await isolatedManager(f.root, entries, [], "0.2.0");
  const offline = new OfficialPlugins(f.runtime, entries);
  const plans = async (manager: OfficialPlugins) => (await manager.list()).plugins;
  assert.equal((await plans(offline))[1].steps[0].action, "reuse");
  assert.match((await plans(new FutureHost(f.runtime)))[1].reason, /尚未验证适用于当前 WhaleLife/);

  const path = join(f.root, "config/community-installs.json");
  const legacy = JSON.parse(await readFile(path, "utf8"));
  assert.equal(legacy.officialInstalls[0].hostRange, ">=0.1.0 <0.2.0");
  delete legacy.officialInstalls[0].hostRange;
  await writeFile(path, JSON.stringify(legacy));
  const [installed, requiresParent] = await plans(offline);
  assert.equal(installed.recognized, true);
  assert.equal(installed.action, "uninstall");
  assert.equal(requiresParent.action, null);
  assert.match(requiresParent.reason, /尚未验证适用于当前 WhaleLife/);
  assert.equal((await f.get("bilibili")).steps[0].action, "reuse");
});

test("package reads wait through activation and rollback while progress remains live", async t => {
  const f = await fixture(t, true);
  const {runtime} = f;
  const load = runtime.loadPath.bind(runtime), stop = runtime.stop.bind(runtime);
  let list: ReturnType<typeof f.manager.list> | undefined;
  const observations: string[] = [];
  const observe = () => {
    const active = runtime.packageProgress.snapshot().active!;
    assert.equal(active.id, "surf/bilibili");
    assert.equal(active.action, "install");
    assert.equal(active.bytesPerSecond, 0);
    observations.push(active.phase);
  };
  t.mock.method(runtime, "loadPath", async (id: string) => {
    if (id === "surf/bilibili") {
      assert.equal(runtime.records.get("surf").status, "active");
      observe();
      list = f.manager.list().then(result => { observations.push("read"); return result; });
      await new Promise(resolve => setImmediate(resolve));
    }
    return load(id);
  });
  t.mock.method(runtime, "stop", async (id: string) => {
    if (id === "surf") observe();
    return stop(id);
  });
  await assert.rejects(f.apply("bilibili"), /test initialization failure/);
  assert.ok(list);
  assert.deepEqual((await list).recognizedRuntimeIds, []);
  assert.deepEqual(observations, ["applying", "rollback", "read"]);
  assert.deepEqual(runtime.packageProgress.snapshot(), {active:null});
});

test("uninstall closes admission and drains active views before stopping a plugin", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  const plan = await f.get("surf");
  const {runtime} = f;
  const enter = runtime.beginPackageCommit.bind(runtime);
  let started!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(runtime, "beginPackageCommit", () => {
    const finish = enter();
    started();
    return finish;
  });
  const early = runtime.managePackages(async () => {
    await held;
    return runtime.records.get("surf")?.status;
  }, "read");
  const uninstall = f.manager.apply(plan);
  try {
    await Promise.race([ready, uninstall]);
    assert.ok(runtime.pendingPackageCommit);
    assert.equal(runtime.packageProgress.snapshot().active?.action, "uninstall");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runtime.records.get("surf").status, "active");
  } finally { release(); }
  assert.equal(await early, "active");
  await uninstall;
  assert.deepEqual(runtime.packageProgress.snapshot(), {active:null});
  assert.equal((await f.get("surf")).installed, false);
});

test("failed activation removes fresh packages and restores an existing disabled or active dependency", async t => {
  const f = await fixture(t, true);
  await assert.rejects(f.apply("bilibili"), (err: any) => /启用插件失败/.test(err.message) && err.rolledBack.length === 2);
  assert.equal(f.runtime.records.size, 0);
  await f.apply("surf");
  await f.runtime.action("surf", "stop");
  await assert.rejects(f.apply("bilibili"), /test initialization failure/);
  assert.equal(f.runtime.records.get("surf").status, "stopped");
  assert.equal(f.runtime.pluginState.enabled("surf"), false);
  await f.runtime.action("surf", "start");
  await assert.rejects(f.apply("bilibili"), /test initialization failure/);
  assert.equal(f.runtime.records.get("surf").status, "active");
  assert.equal(f.runtime.records.has("surf/bilibili"), false);
});

test("manual releases are recognized, dependency upgrades require user action, and modified scripts stay on disk", async t => {
  const f = await fixture(t, false, "1.1.0");
  const directory = join(f.root, "plugins/surf");
  await mkdir(directory, { recursive: true });
  for (const file of f.parentFiles) await writeFile(join(directory, file.path), file.bytes);
  await f.runtime.loadPath("surf");
  assert.match((await f.get("bilibili")).reason, /请先升级.*1.1.0/);
  const old = await f.get("surf");
  assert.equal(old.recognized, true);
  const script = join(f.root, "plugins/surf/index.ts");
  await writeFile(script, "// locally edited");
  const modified = await f.get("surf");
  assert.equal(modified.installed, true);
  assert.equal(modified.recognized, false);
  await assert.rejects(f.manager.apply(old));
  assert.equal(await readFile(script, "utf8"), "// locally edited");
  assert.equal(f.runtime.records.get("surf").status, "active");
});

test("a separately distributed official build identifies its installed runtime without granting package actions", async t => {
  const f = await fixture(t);
  await f.apply("surf");
  // Inventories are resolved relative to the host module. Keep the synthetic registry and its files in this test's host.
  const market = join(f.root, "market");
  const inventory = Buffer.from(JSON.stringify({ format: 1,
    files: f.parentFiles.map(file => ({ path: file.path, size: file.bytes.length, sha256: hash(file.bytes) })),
  }));
  const build = { runtimeId: "surf", version: "1.0.0", platform: process.platform, arch: process.arch,
    sourceCommit: "1".repeat(40), sha256: hash(inventory) };
  const LocalManager = await isolatedManager(f.root, [], [build]);
  await writeFile(join(market, "inventories", build.sha256 + ".json"), inventory);
  const manager = new LocalManager(f.runtime);
  assert.deepEqual(await manager.list(), { plugins: [], recognizedRuntimeIds: ["surf"] });
  for (const action of ["install", "uninstall"]) {
    await assert.rejects(manager.apply({ id: "surf", action, planKey: "" }), /请选择官方目录内的插件/);
  }
  for (const variant of [{ runtimeId: "other/surf" }, { version: "0.9.0" }]) {
    const mismatched = new LocalManager(f.runtime, [], [{ ...build, ...variant }]);
    assert.deepEqual((await mismatched.list()).recognizedRuntimeIds, []);
  }
  await writeFile(join(f.root, "plugins/surf/index.ts"), "// changed by local user");
  assert.deepEqual((await manager.list()).recognizedRuntimeIds, []);
});

test("official and community plugin operations require a logged-in same-origin console and JSON mutation", async t => {
  const f = await fixture(t);
  const web = await startWeb({ web: { port: 0 } }, { channels: {}, logger: { info() {}, error() {} } }, f.runtime);
  t.after(() => web.close());
  const address = web.server.address() as { port: number };
  const base = "http://127.0.0.1:" + address.port;
  const login = await fetch(base + "/api/login", { method: "POST", body: "{}" });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  for (const route of ["/api/official-plugins", "/api/community-plugins"]) {
    const path = base + route;
    assert.equal((await fetch(path)).status, 401);
    assert.equal((await fetch(path + "/apply", { method: "POST" })).status, 401);
    assert.equal((await fetch(path + "/apply", { method: "POST", headers: { cookie, origin: "https://example.invalid" } })).status, 403);
    assert.equal((await fetch(path + "/apply", { method: "POST", headers: { cookie } })).status, 415);
  }
  const suppliedAsset = await fetch(base + "/api/community-plugins/apply", {
    method: "POST", headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "sample", action: "install", planKey: "a".repeat(64), assetUrl: "https://example.invalid/sample.gz" }),
  });
  assert.equal(suppliedAsset.status, 400);
});

test("console preset reads wait for a package commit but progress never waits for it", async t => {
  const { runtime } = await fixture(t);
  const web = await startWeb({web:{port:0}}, {channels:{}, logger:{info() {}, error() {}}}, runtime);
  t.after(() => web.close());
  const base = "http://127.0.0.1:" + (web.server.address() as {port:number}).port;
  const login = await fetch(base + "/api/login", {method:"POST", body:"{}"});
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  await login.json();
  const get = async (path: string) => {
    const response = await fetch(base + path, {headers:{cookie}, signal:AbortSignal.timeout(5000)});
    assert.equal(response.status, 200);
    return response.json();
  };
  let admitted!: () => void;
  const waiting = new Promise<void>(resolve => { admitted = resolve; });
  const manage = runtime.managePackages.bind(runtime);
  t.mock.method(runtime, "managePackages", (...args: Parameters<Runtime["managePackages"]>) => {
    const pending = manage(...args);
    if (args[1] === "read") admitted();
    return pending;
  });
  const presets = t.mock.method(runtime, "listModelPresets");
  runtime.packageProgress.begin({id:"example", name:"example", action:"install"});
  runtime.packageProgress.stage("rollback");
  const finish = runtime.beginPackageCommit();
  const response = get("/api/model-config/presets");
  try {
    await Promise.race([waiting, response]);
    assert.equal((await get("/api/plugin-packages/progress")).active.phase, "rollback");
    assert.equal(presets.mock.callCount(), 0);
  } finally {
    finish();
    runtime.packageProgress.clear();
  }
  assert.deepEqual(await response, {presets:[]});
  assert.equal(presets.mock.callCount(), 1);
});

test("graceful shutdown finishes an accepted package transaction before closing plugin services", async t => {
  const { runtime } = await fixture(t);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let finished = false;
  const pending = runtime.managePackages(async () => { await gate; finished = true; });
  const shutdown = runtime.finishManagement();
  await assert.rejects(runtime.managePackages(async () => {}), /正在关闭/);
  assert.equal(finished, false);
  release();
  await Promise.all([pending, shutdown]);
  assert.equal(finished, true);
});

test("shutdown while activating a second plugin protects both packages through rollback", async t => {
  const f = await fixture(t);
  const load = f.runtime.loadPath.bind(f.runtime);
  const stop = f.runtime.stop.bind(f.runtime);
  let closing: Promise<void> | undefined;
  t.mock.method(f.runtime, "loadPath", async (id: string) => {
    if (id === "surf/bilibili") {
      assert.equal(f.runtime.records.get("surf").status, "active");
      assert.ok(f.runtime.pendingPackageCommit);
      closing = f.runtime.finishManagement();
    }
    return load(id);
  });
  t.mock.method(f.runtime, "stop", async (id: string) => {
    assert.ok(f.runtime.pendingPackageCommit);
    return stop(id);
  });
  const plan = await f.get("bilibili");
  await assert.rejects(f.manager.apply(plan), (error: any) => /正在关闭/.test(error.message) &&
    error.rolledBack.join(",") === "撤回新装的bilibili,撤回新装的surf");
  assert.ok(closing); await closing;
  assert.equal(f.runtime.pendingPackageCommit, undefined);
  assert.equal(f.runtime.records.size, 0);
  await assert.rejects(readFile(join(f.root,"plugins/surf/plugin.yaml")), { code:"ENOENT" });
  await assert.rejects(readFile(join(f.root,"plugins/surf/sub/bilibili/plugin.yaml")), { code:"ENOENT" });
});
