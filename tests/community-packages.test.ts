import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CommunityPackages, installedCommunityPackages, type ReviewedCommunityEntry, type ReviewedCommunityRelease } from "../core/community-packages.ts";
import { readPackageInstalls } from "../core/community-install-receipts.ts";
import { Runtime } from "../core/runtime.ts";
import { startWeb } from "../core/web.ts";
import { temporaryDirectory } from "./temporary-directory.ts";
import { compatibleHostFloor } from "../core/package-host-range.ts";

const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const program = "export function apply(){}";
test("reviewed host ranges accept newer stable hosts and enforce numeric lower and upper bounds", () => {
  for (const host of ["0.1.0", "0.1.1", "0.1.10", "1.0.0"]) assert.equal(compatibleHostFloor("0.1.0", host), "0.1.0");
  assert.equal(compatibleHostFloor("0.1.10", "0.1.2"), undefined);
  assert.equal(compatibleHostFloor(">=0.1.0 <=0.1.10", "0.1.10"), "0.1.0");
  assert.equal(compatibleHostFloor(">=0.1.0 <0.1.10", "0.1.10"), undefined);
  assert.equal(compatibleHostFloor("=0.1.0", "0.1.1"), undefined);
  assert.equal(compatibleHostFloor("=0.1.0", "0.1.0"), "0.1.0");
  assert.equal(compatibleHostFloor("0.1.0", "0.1.1-preview"), undefined);
});
async function fixture(t: TestContext) {
  const root = await temporaryDirectory("whale-community-install-");
  const runtime = new Runtime(root, {info() {}, error() {}, warn() {}} as any);
  t.after(() => runtime.bus.stop());
  await runtime.bus.start();
  await runtime.scan();
  const assets = new Map<string, Buffer>(), downloads: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string) => {
    const href = String(url);
    downloads.push(href);
    const bytes = assets.get(href);
    return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, {status:404});
  });
  function plugin(id: string, version = "1.0.0", options: {deps?: Record<string,string>; extra?: Record<string,string>;
    children?: string[]; source?: string; manifest?: Record<string,unknown>} = {}) {
    const repository = "https://github.com/testing/" + id.replaceAll("/", "-");
    const assetUrl = repository + "/releases/download/v" + version + "/plugin.wlpkg.gz";
    const manifest = {id:id.split("/").at(-1), name:id, version, description:"test", ...options.manifest};
    const files = Object.entries({"plugin.yaml":JSON.stringify(manifest), "index.ts":options.source ?? program, ...options.extra})
      .map(([path, text]) => ({path, bytes:Buffer.from(text)}));
    const inventory = files.map(f => ({path:f.path, size:f.bytes.length, sha256:hash(f.bytes)}));
    const packed = gzipSync(Buffer.concat([Buffer.from(JSON.stringify({format:1, files:inventory}) + "\n"), ...files.map(f => f.bytes)]));
    assets.set(assetUrl, packed);
    const release: ReviewedCommunityRelease = {version, platform:"any", arch:"any", hostRange:"0.1.0",
      sha256:hash(packed), sizeBytes:packed.length, assetUrl, dependencies:options.deps ?? {}, bundledPluginIds:options.children};
    const entry: ReviewedCommunityEntry = {id, name:id, description:"fixture", repository, installation:repository,
      dependencies:Object.keys(release.dependencies), verifiedReleases:[release]};
    return {entry, release, packed, files};
  }
  return {root, runtime, assets, downloads, plugin, manager:(entries: ReviewedCommunityEntry[]) => new CommunityPackages(runtime, entries)};
}
async function row(manager: CommunityPackages, id: string) {
  const result = (await manager.list()).plugins.find(p => p.id === id);
  assert.ok(result);
  return result;
}

test("the web confirmation rejects a withdrawn or changed approval and cannot bypass the manual check", async t => {
  const localFetch = globalThis.fetch;
  const f = await fixture(t), old = f.plugin("notes"), next = f.plugin("notes","1.1.0");
  const manager = f.manager([old.entry]);
  await manager.apply(await row(manager,"notes"));
  const catalog = "https://raw.githubusercontent.com/iinukami/whalelife/main/market/catalog.json";
  const publish = (community: unknown[]) => f.assets.set(catalog,Buffer.from(JSON.stringify({official:[],community})));
  publish([next.entry]);
  const web = await startWeb({web:{port:0}}, {channels:{},logger:{info(){},error(){}}}, f.runtime);
  t.after(() => web.close());
  const origin = "http://127.0.0.1:" + (web.server.address() as {port:number}).port;
  const cookie = (await localFetch(origin+"/api/login",{method:"POST",body:"{}"})).headers.get("set-cookie")!.split(";")[0];
  const post = (route: string, body: unknown) => localFetch(origin+route,{method:"POST",
    headers:{cookie,origin,"content-type":"application/json"},body:JSON.stringify(body)});
  const input = {id:"notes",source:"community",version:"1.1.0"};
  const stale = await post("/api/plugin-updates/preview",input);
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).code,"PLUGIN_UPDATE_CHECK_REQUIRED");
  const direct = await post("/api/plugin-updates/apply",{...input,planKey:"a".repeat(64)});
  assert.equal(direct.status,409);
  assert.equal((await direct.json()).code,undefined);
  assert.ok(!f.downloads.includes(next.release.assetUrl));
  const check = await post("/api/plugin-updates/check",{});
  assert.equal((await check.json()).updates[0].latestVersion,"1.1.0");
  const preview = await (await post("/api/plugin-updates/preview",input)).json();
  assert.ok(preview.planKey,preview.reason);
  const confirmed = {...input,planKey:preview.planKey};
  assert.equal((await post("/api/official-plugins/apply",{...confirmed,action:"update"})).status,409);
  assert.equal((await post("/api/plugin-updates/apply",{...confirmed,assetUrl:next.release.assetUrl})).status,400);
  publish([]);
  assert.equal((await post("/api/plugin-updates/apply",confirmed)).status,409);
  publish([{...next.entry,verifiedReleases:[{...next.release,sha256:"e".repeat(64)}]}]);
  assert.equal((await post("/api/plugin-updates/apply",confirmed)).status,409);
  assert.equal(f.runtime.records.get("notes").manifest.version,"1.0.0");
  assert.ok(!f.downloads.includes(next.release.assetUrl));
  publish([next.entry]);
  const saved = await post("/api/plugin-updates/apply",confirmed);
  assert.equal(saved.status,200,await saved.text());
  assert.equal(f.runtime.records.get("notes").manifest.version,"1.1.0");
  assert.equal((await post("/api/plugin-updates/apply",confirmed)).status,409);
});

test("a matching reviewed child cannot be removed separately from an unrecognized manual parent build", async t => {
  const f = await fixture(t);
  const child = f.plugin("manual-studio/brush", "1.0.0", {deps:{"manual-studio":"1.0.0"}});
  const parent = f.plugin("manual-studio", "1.0.0", {children:[child.entry.id],
    extra:Object.fromEntries(child.files.map(file => ["sub/brush/" + file.path, file.bytes.toString()]))});
  const store = f.manager([parent.entry]);
  await store.apply(await row(store, parent.entry.id));
  // Simulate a manual installation which included byte-identical reviewed child files.
  await writeFile(join(f.root,"config/community-installs.json"),JSON.stringify({format:1,installs:[]}));
  await writeFile(join(f.root,".artifacts/official-packages",child.release.sha256 + ".wlpkg.gz"),child.packed);
  const newer = f.plugin(parent.entry.id,"1.1.0");
  for (const reviews of [[child.entry], [newer.entry,child.entry]]) {
    const managed = await installedCommunityPackages(f.runtime,reviews);
    assert.ok(!managed.plugins.some(p => p.id === child.entry.id));
    await assert.rejects(managed.preview(child.entry.id), /独立社区发行包/);
    await assert.rejects(managed.apply(child.entry.id,"0".repeat(64)), /独立社区发行包/);
  }
  const otherBuild = f.plugin(parent.entry.id);
  const managed = await installedCommunityPackages(f.runtime,[otherBuild.entry,child.entry]);
  const unverified = await managed.preview(child.entry.id);
  assert.equal(unverified.action,null);
  assert.match(unverified.reason,/不能确认|无法核对/);
  await assert.rejects(managed.apply(child.entry.id,"0".repeat(64)));
  await writeFile(join(f.root,"config/community-installs.json"),JSON.stringify({format:1,installs:[{
    id:child.entry.id, name:child.entry.name, version:child.release.version, sha256:child.release.sha256,
    dependencies:[parent.entry.id], repository:child.entry.repository,
  }]}));
  const orphan = await installedCommunityPackages(f.runtime,[]);
  assert.ok(orphan.plugins.some(p => p.id === child.entry.id));
  assert.equal((await orphan.preview(child.entry.id)).action,null);
  await assert.rejects(orphan.apply(child.entry.id,"0".repeat(64)));
  assert.equal(f.runtime.records.get(child.entry.id).status,"active");
  assert.equal(await readFile(join(f.root,"plugins/manual-studio/sub/brush/index.ts"),"utf8"),program);
});

test("an independently installed community add-on under an official parent uses the current parent's ownership", async t => {
  const f = await fixture(t);
  const repository = "https://github.com/iinukami/whalelife-plugin-surf";
  const parent = f.plugin("surf", "7.0.1", {manifest:{repository}});
  const child = f.plugin("surf/douyin", "1.0.0", {deps:{surf:"7.0.0"}});
  const cache = join(f.root,".artifacts/official-packages"), base = join(f.root,"plugins/surf"), sub = join(base,"sub/douyin");
  await mkdir(cache,{recursive:true});
  await mkdir(sub,{recursive:true});
  for (const [plugin,dir] of [[parent,base], [child,sub]] as const) {
    await writeFile(join(cache,plugin.release.sha256 + ".wlpkg.gz"),plugin.packed);
    for (const file of plugin.files) await writeFile(join(dir,file.path),file.bytes);
  }
  await f.runtime.loadPath("surf");
  assert.equal(f.runtime.records.get(child.entry.id).status,"active");
  const receipts = {format:1, installs:[{id:child.entry.id,name:"抖音",version:child.release.version,sha256:child.release.sha256,
    repository:child.entry.repository,dependencies:["surf"],dependencyVersions:{surf:"7.0.0"}}],
    officialInstalls:[{id:"surf",name:"网上冲浪",version:parent.release.version,sha256:parent.release.sha256,
      repository,platform:process.platform,arch:process.arch,bundledPluginIds:[],preserve:[],dependencies:[]}]};
  const receiptFile = join(f.root,"config/community-installs.json");
  await mkdir(join(f.root,"config"),{recursive:true});
  await writeFile(receiptFile,JSON.stringify(receipts));
  const independent = await installedCommunityPackages(f.runtime,[]);
  assert.deepEqual(independent.plugins.map(p => p.id),[child.entry.id]);
  const approved = await independent.preview(child.entry.id);
  assert.equal(approved.action,"uninstall",approved.reason);

  // A previous receipt of the child cannot authorize changing another, unknown build of its parent.
  await writeFile(receiptFile,JSON.stringify({...receipts,officialInstalls:[]}));
  const unknown = await installedCommunityPackages(f.runtime,[]);
  assert.equal((await unknown.preview(child.entry.id)).action,null);
  await assert.rejects(unknown.apply(child.entry.id,approved.planKey));
  assert.equal(f.runtime.records.get(child.entry.id).status,"active");

  await writeFile(receiptFile,JSON.stringify(receipts));
  const confirmed = await installedCommunityPackages(f.runtime,[]);
  await confirmed.apply(child.entry.id,(await confirmed.preview(child.entry.id)).planKey);
  assert.equal(f.runtime.records.get("surf").status,"active");
  assert.equal(await readFile(join(base,"index.ts"),"utf8"),program);
  assert.ok(!f.runtime.records.has(child.entry.id));
});

test("management can preview and remove delisted packages offline, with separate ownership for independent children", async t => {
  const localFetch = globalThis.fetch;
  const f = await fixture(t);
  const studio = f.plugin("studio-tools", "1.0.0", {children:["studio-tools/brush"],
    manifest:{repository:"https://github.com/testing/studio-tools"}, extra:{
    "sub/brush/plugin.yaml":JSON.stringify({id:"brush",name:"Brush",description:"fixture",version:"0.3.0"}),
    "sub/brush/index.ts":program,
  }});
  const pen = f.plugin("studio-tools/pen", "1.0.0", {deps:{"studio-tools":"1.0.0"}});
  const store = f.manager([studio.entry, pen.entry]);
  await store.apply(await row(store, pen.entry.id));
  const receiptFile = join(f.root,"config/community-installs.json");
  const receipts = JSON.parse(await readFile(receiptFile,"utf8"));
  for (const receipt of receipts.installs) { delete receipt.repository; delete receipt.bundledPluginIds; }
  await writeFile(receiptFile, JSON.stringify(receipts)); // Older builds did not save these fields.
  const installed = await row(store, studio.entry.id);
  assert.equal(installed.action, "installed");
  assert.equal(installed.planKey, "");

  const web = await startWeb({web:{port:0}}, {channels:{},logger:{info(){},error(){}}}, f.runtime);
  t.after(() => web.close());
  const origin = "http://127.0.0.1:" + (web.server.address() as {port:number}).port;
  const cookie = (await localFetch(origin+"/api/login",{method:"POST",body:"{}"})).headers.get("set-cookie")!.split(";")[0];
  const manage = "/api/community-plugins/manage", uninstall = "/api/community-plugins/uninstall/";
  const get = () => localFetch(origin+manage, {headers:{cookie}});
  const post = (op: string, data: unknown) => localFetch(origin+uninstall+op, {method:"POST",
    headers:{cookie,origin,"content-type":"application/json"},body:JSON.stringify(data)});
  const preview = (id: string) => post("preview",{id}).then(r => r.json());
  const remove = (id: string, planKey: string) => post("apply",{id,planKey});
  const downloads = [...f.downloads];
  assert.equal((await localFetch(origin+manage)).status,401);
  assert.deepEqual((await (await get()).json()).plugins.map((p:any) => p.id).sort(),["studio-tools","studio-tools/pen"]);
  let owner = await preview(studio.entry.id);
  assert.equal(owner.action,null);
  assert.match(owner.reason,/studio-tools\/pen/);
  for (const id of ["studio-tools/brush","qq","unrelated"]) {
    assert.equal((await post("preview",{id})).status,409);
    assert.equal((await remove(id,"0".repeat(64))).status,409);
  }
  assert.equal((await post("preview",{id:studio.entry.id,directory:"plugins"})).status,400);
  assert.equal((await remove(studio.entry.id,"fake-key")).status,400);
  const child = await preview(pen.entry.id);
  assert.equal(child.action,"uninstall",child.reason);
  const archive = join(f.root,".artifacts/official-packages",studio.release.sha256 + ".wlpkg.gz");
  await writeFile(archive, Buffer.from("damaged ancestor"));
  assert.match((await preview(pen.entry.id)).reason,/不能确认此子插件可单独卸载/);
  assert.equal((await remove(pen.entry.id,child.planKey)).status,409);
  await writeFile(archive,studio.packed);
  assert.equal((await remove(pen.entry.id,child.planKey)).status,200);
  assert.equal((await remove(pen.entry.id,child.planKey)).status,409);
  await writeFile(archive, Buffer.from("damaged cache"));
  const unverifiable = await preview(studio.entry.id);
  assert.equal(unverifiable.action,null); // Neither this delisted legacy receipt nor its damaged archive proves the repository.
  assert.equal(unverifiable.planKey,"");
  assert.ok(unverifiable.reason);
  await writeFile(archive,studio.packed);
  owner = await preview(studio.entry.id);
  assert.equal(owner.action,"uninstall",owner.reason);
  assert.deepEqual(owner.bundledPlugins,[{id:"studio-tools/brush",name:"Brush"}]);
  const script = join(f.root,"plugins/studio-tools/sub/brush/index.ts");
  await writeFile(script,program+" // edited");
  const stale = await remove(studio.entry.id,owner.planKey);
  assert.equal(stale.status,409);
  assert.ok((await stale.json()).error);
  assert.equal(await readFile(script,"utf8"),program+" // edited");
  await writeFile(script,program);
  const saved = await remove(studio.entry.id,(await preview(studio.entry.id)).planKey);
  assert.equal(saved.status,200,await saved.text());
  assert.equal(f.runtime.records.has("studio-tools/brush"),false);
  assert.deepEqual(JSON.parse(await readFile(receiptFile,"utf8")).installs,[]);
  assert.deepEqual((await (await get()).json()).plugins,[]);
  assert.deepEqual(f.downloads,downloads);
});

test("extra children leave with a verified program backup; independently managed children still block parent removal", async t => {
  const f = await fixture(t), parent = f.plugin("paint-pack");
  const child = f.plugin("paint-pack/brush", "1.0.0", {deps:{"paint-pack":"1.0.0"}, manifest:{name:"画笔"}});
  const store = f.manager([parent.entry, child.entry]);
  await store.apply(await row(store, child.entry.id));
  const receiptFile = join(f.root, "config/community-installs.json");
  const receipts = JSON.parse(await readFile(receiptFile, "utf8"));
  const managed = await installedCommunityPackages(f.runtime, []);
  assert.ok(managed.plugins.some(p => p.id === child.entry.id));
  assert.equal((await managed.preview(child.entry.id)).action, "uninstall");
  assert.match((await managed.preview(parent.entry.id)).reason, /请先卸载依赖它的插件/);

  // The same on-disk child can also come from a separate attachment outside the store.
  receipts.installs = receipts.installs.filter((r: {id: string}) => r.id !== child.entry.id);
  await writeFile(receiptFile, JSON.stringify(receipts));
  const extra = await installedCommunityPackages(f.runtime, []);
  assert.deepEqual(extra.plugins.map(p => p.id), [parent.entry.id]);
  const plan = await extra.preview(parent.entry.id);
  assert.equal(plan.action, "uninstall", plan.reason);
  assert.deepEqual(plan.removalBackup?.extraPlugins,[{id:child.entry.id,name:"画笔"}]);
  await assert.rejects(extra.apply(parent.entry.id, "0".repeat(64)), /状态已变化/);
  assert.equal(await readFile(join(f.root, "plugins/paint-pack/index.ts"), "utf8"), program);
  assert.equal(await readFile(join(f.root, "plugins/paint-pack/sub/brush/index.ts"), "utf8"), program);

  const pen = f.plugin("paint-pack/pen", "1.0.0", {deps:{"paint-pack":"1.0.0"}});
  const withPen = f.manager([parent.entry, pen.entry]);
  await withPen.apply(await row(withPen, pen.entry.id));
  const mixed = await installedCommunityPackages(f.runtime, []);
  const reason = (await mixed.preview(parent.entry.id)).reason;
  assert.match(reason, /请先卸载依赖它的插件：paint-pack\/pen。/);
  await assert.rejects(mixed.apply(parent.entry.id,plan.planKey), /paint-pack\/pen/);
  await mixed.apply(pen.entry.id,(await mixed.preview(pen.entry.id)).planKey);
  const confirmed = await installedCommunityPackages(f.runtime,[]);
  const result = await confirmed.apply(parent.entry.id,(await confirmed.preview(parent.entry.id)).planKey);
  assert.ok(result.backupPath);
  assert.equal(await readFile(join(f.root,result.backupPath,"program/sub/brush/index.ts"),"utf8"),program);
  assert.equal(f.runtime.records.has(child.entry.id),false);
  assert.equal(f.runtime.records.has(parent.entry.id),false);
});

test("manual installs from the listed repository can back up edits offline even without a release archive", async t => {
  for (const mode of ["missing-cache","instructions","retired-version"]) {
    const f = await fixture(t), id = "local-notes", version = "1.0.0", repository = "https://github.com/testing/local-notes";
    const pkg = f.plugin(id,version,{manifest:{repository}});
    const entry = mode === "retired-version" ? f.plugin(id,"2.0.0").entry :
      {...pkg.entry,version,...(mode === "instructions" && {verifiedReleases:undefined})};
    const dir = join(f.root,"plugins",id);
    await mkdir(join(dir,"data"),{recursive:true});
    for (const file of pkg.files) await writeFile(join(dir,file.path),file.bytes);
    await writeFile(join(dir,"local-file.txt"),"custom");
    await writeFile(join(dir,"data/note.txt"),"note");
    await f.runtime.loadPath(id);
    const manager = await installedCommunityPackages(f.runtime,[entry]);
    const before = await manager.preview(id);
    assert.equal(before.action,"uninstall",before.reason);
    assert.equal(before.removalBackup?.fileCount,3);
    await writeFile(join(dir,"local-file.txt"),"latest");
    await assert.rejects(manager.apply(id,before.planKey),/状态已变化/);
    const plan = await manager.preview(id);
    const result = await manager.apply(id,plan.planKey);
    assert.ok(result.backupPath);
    assert.equal(await readFile(join(f.root,result.backupPath,"program/local-file.txt"),"utf8"),"latest");
    assert.equal(await readFile(join(dir,"data/note.txt"),"utf8"),"note");
    assert.deepEqual(f.downloads,[]);
  }
});

test("a matching marketplace ID alone cannot authorize removal of an unrelated manual installation", async t => {
  const f = await fixture(t), entry = f.plugin("local-notes").entry;
  const dir = join(f.root,"plugins/local-notes");
  await mkdir(dir);
  await writeFile(join(dir,"index.ts"),program);
  for (const repository of [undefined,"https://github.com/elsewhere/local-notes"]) {
    await writeFile(join(dir,"plugin.yaml"),JSON.stringify({id:entry.id,name:"private plugin",version:"1.0.0",description:"custom",repository}));
    if (f.runtime.records.has(entry.id)) await f.runtime.stop(entry.id);
    await f.runtime.loadPath(entry.id);
    const manager = await installedCommunityPackages(f.runtime,[entry]);
    const plan = await manager.preview(entry.id);
    assert.equal(plan.action,null);
    assert.equal(plan.planKey,"");
    await assert.rejects(manager.apply(entry.id,"0".repeat(64)));
    assert.equal(await readFile(join(dir,"index.ts"),"utf8"),program);
  }
});

test("editing a parent does not trap an independently installed child; data-only historical receipts do not block the parent", async t => {
  const f = await fixture(t), parent = f.plugin("custom-paint"), child = f.plugin("custom-paint/pen","1.0.0",{deps:{"custom-paint":"1.0.0"}});
  const entries = [parent.entry,child.entry], store = f.manager(entries);
  await store.apply(await row(store,child.entry.id));
  const local = () => installedCommunityPackages(f.runtime,entries);
  const childDir = join(f.root,"plugins/custom-paint/sub/pen");
  const receiptFile = join(f.root,"config/community-installs.json");
  const original = JSON.parse(await readFile(receiptFile,"utf8"));
  await writeFile(join(f.root,"plugins/custom-paint/index.ts"),program + " // customized");
  await mkdir(join(childDir,"data"));
  await writeFile(join(childDir,"data/note"),"survives both removals");
  const manager = await local();
  assert.match((await manager.preview(parent.entry.id)).reason,/请先卸载.*pen/);
  const independent = await manager.preview(child.entry.id);
  assert.equal(independent.action,"uninstall",independent.reason);
  await manager.apply(child.entry.id,independent.planKey);
  // v0.1.8 could leave a receipt after all the child's program files were already removed.
  await writeFile(receiptFile,JSON.stringify(original));
  await writeFile(join(childDir,"remaining.ts"),program);
  assert.match((await (await local()).preview(parent.entry.id)).reason,/请先卸载.*pen/);
  await unlink(join(childDir,"remaining.ts"));
  const clean = await local(), allowed = await clean.preview(parent.entry.id);
  assert.equal(allowed.action,"uninstall",allowed.reason);
  assert.ok(allowed.removalBackup);
  await clean.apply(parent.entry.id,allowed.planKey);
  assert.deepEqual(JSON.parse(await readFile(receiptFile,"utf8")).installs,[]);
  assert.equal(await readFile(join(childDir,"data/note"),"utf8"),"survives both removals");
});

test("a disk-only extra with a listed ID but no receipt or runtime entry has a backup path through its parent", async t => {
  const f = await fixture(t), parent = f.plugin("canvas-host","1.0.0",{manifest:{sub:[]}}), child = f.plugin("canvas-host/extra","1.0.0",
    {deps:{"canvas-host":"1.0.0"},manifest:{name:"额外附件",repository:"https://github.com/testing/canvas-host-extra"}});
  const store = f.manager([parent.entry]);
  await store.apply(await row(store,parent.entry.id));
  const childDir = join(f.root,"plugins/canvas-host/sub/extra");
  await mkdir(childDir,{recursive:true});
  for (const file of child.files) await writeFile(join(childDir,file.path),file.bytes);
  assert.equal(f.runtime.records.has(child.entry.id),false);
  const manager = await installedCommunityPackages(f.runtime,[parent.entry,child.entry]);
  assert.deepEqual(manager.plugins.map(x => x.id),[parent.entry.id]);
  const plan = await manager.preview(parent.entry.id);
  assert.equal(plan.action,"uninstall",plan.reason);
  assert.deepEqual(plan.removalBackup?.extraPlugins,[{id:child.entry.id,name:"额外附件"}]);
  const result = await manager.apply(parent.entry.id,plan.planKey);
  assert.ok(result.backupPath);
  assert.equal(await readFile(join(f.root,result.backupPath,"program/sub/extra/index.ts"),"utf8"),program);
});

test("cold install uses reviewed bytes only on confirmation, keeps old data, and serializes double clicks", async t => {
  const f = await fixture(t), top = f.plugin("notes"), manual = {...f.plugin("manual").entry, verifiedReleases:undefined};
  const manager = f.manager([top.entry, manual]);
  await mkdir(join(f.root, "plugins/notes/data"), {recursive:true});
  await writeFile(join(f.root, "plugins/notes/data/entry"), "old note");
  const plan = await row(manager, "notes");
  assert.equal(plan.action, "install");
  assert.deepEqual((await manager.list()).plugins.map(p => p.id), ["notes"]);
  await assert.rejects(manager.apply({id:"notes",action:"install",planKey:"stale"}), /重新确认|状态已变化/);
  await assert.rejects(manager.apply({id:"manual",action:"install",planKey:plan.planKey}), /审核/);
  assert.deepEqual(f.downloads, []);
  const result = await Promise.allSettled([manager.apply(plan), manager.apply(plan)]);
  assert.equal(result.filter(x => x.status === "fulfilled").length, 1);
  assert.deepEqual(f.downloads, [top.release.assetUrl]);
  assert.equal(f.runtime.records.get("notes").status, "active");
  assert.equal(await readFile(join(f.root,"plugins/notes/data/entry"),"utf8"), "old note");
  assert.equal((await row(manager,"notes")).action,"installed");
  const receipts = JSON.parse(await readFile(join(f.root,"config/community-installs.json"),"utf8")).installs;
  assert.deepEqual(receipts.map((r:any) => [r.id,r.sha256]), [["notes",top.release.sha256]]);
});

test("a same-ID manual installation with different code is neither adopted nor overwritten", async t => {
  const f = await fixture(t), note = f.plugin("notes"), manager = f.manager([note.entry]);
  await mkdir(join(f.root,"plugins/notes"), {recursive:true});
  await writeFile(join(f.root,"plugins/notes/plugin.yaml"), JSON.stringify({id:"notes",name:"other",description:"other",version:"1.0.0"}));
  await writeFile(join(f.root,"plugins/notes/index.ts"), program + " // local");
  await f.runtime.loadPath("notes");
  const plan = await row(manager,"notes");
  assert.equal(plan.action,"blocked"); assert.match(plan.reason,/归属/);
  await assert.rejects(manager.apply({...plan,action:"install"}));
  assert.deepEqual(f.downloads,[]);
  assert.equal(await readFile(join(f.root,"plugins/notes/index.ts"),"utf8"),program + " // local");
});

test("manual community upgrades verify a missing old archive before replacing any installed file", async t => {
  for (const changed of [false,true]) {
    const f = await fixture(t), old = f.plugin("manual-note"), next = f.plugin("manual-note","1.1.0");
    const dir = join(f.root,"plugins",old.entry.id);
    await mkdir(dir);
    for (const file of old.files) await writeFile(join(dir,file.path),file.bytes);
    if (changed) await writeFile(join(dir,"index.ts"),program + " // local customization");
    await f.runtime.loadPath(old.entry.id);
    assert.equal((await f.manager([next.entry]).updatePlan(old.entry.id,"1.1.0")).planKey,"");
    next.entry.verifiedReleases!.push(old.release);
    const manager = f.manager([next.entry]), plan = await manager.updatePlan(old.entry.id,"1.1.0");
    assert.equal(plan.action,"update");
    assert.deepEqual(f.downloads,[]);
    const apply = manager.applyUpdate({id:old.entry.id,version:"1.1.0",planKey:plan.planKey});
    if (changed) {
      await assert.rejects(apply,/不一致/);
      assert.equal(await readFile(join(dir,"index.ts"),"utf8"),program + " // local customization");
      assert.equal(f.runtime.records.get(old.entry.id).manifest.version,"1.0.0");
    } else {
      await apply;
      assert.equal(f.runtime.records.get(old.entry.id).manifest.version,"1.1.0");
    }
    assert.deepEqual(new Set(f.downloads),new Set([old.release.assetUrl,next.release.assetUrl]));
  }
});

test("a community approval cannot declare files outside its archive or create a receipt before verification", async t => {
  const f = await fixture(t), sample = f.plugin("notes");
  sample.release.mutableJson = ["editor-options.json"];
  const manager = f.manager([sample.entry]);
  await assert.rejects(manager.apply(await row(manager, "notes")), /JSON 配置/);
  assert.equal(f.runtime.records.has("notes"), false);
  assert.equal((await readPackageInstalls(f.root)).community.has("notes"), false);
  await assert.rejects(readFile(join(f.root, "plugins/notes/index.ts")), {code:"ENOENT"});
});

test("社区旧回执补审只采纳同仓库、版本、平台和摘要的运行路径", async t => {
  const f = await fixture(t), id = "photo", {entry, release} = f.plugin(id);
  const install = f.manager([entry]);
  await install.apply(await row(install, id));
  const shots = join(f.root, "plugins", id, "shots");
  await mkdir(shots);
  await writeFile(join(shots, "old"), "saved");
  const approved = {...release, runtimePaths:["shots"]};
  const preview = async (review: ReviewedCommunityRelease, repository = entry.repository) =>
    (await installedCommunityPackages(f.runtime, [{...entry, repository, verifiedReleases:[review]}])).preview(id);
  const other = "https://github.com/other/photo";
  const differentSource = await preview({...approved, assetUrl:approved.assetUrl.replace(entry.repository, other)}, other);
  assert.ok(differentSource.removalBackup);
  for (const mismatch of [{version:"1.0.1"}, {platform:process.platform === "win32" ? "linux" : "win32"},
    {arch:process.arch === "arm64" ? "x64" : "arm64"}, {sha256:"e".repeat(64)}]) {
    assert.ok((await preview({...approved, ...mismatch})).removalBackup);
  }
  const matched = await preview(approved, entry.repository + "/");
  assert.equal(matched.action, "uninstall", matched.reason);
  assert.equal(matched.removalBackup, undefined);
  assert.equal(await readFile(join(shots, "old"), "utf8"), "saved");
});

test("社区重装不放过运行目录的未登记邻项、子插件同名文件及嵌套硬链接", async t => {
  const f = await fixture(t), id = "viewer", sample = f.plugin(id);
  sample.release.runtimePaths = ["desktop/logs", "desktop/window.json", "shots"];
  const manager = f.manager([sample.entry]), dir = join(f.root, "plugins", id);
  await mkdir(join(dir, "desktop/logs"), {recursive:true});
  await writeFile(join(dir, "desktop/window.json"), "{}");
  await mkdir(join(dir, "sub/demo"), {recursive:true});
  for (const name of ["desktop/window.json.old", "desktop/config.json", "sub/demo/shots"]) {
    const other = join(dir, name);
    await writeFile(other, "foreign");
    assert.equal((await row(manager, id)).action, "blocked");
    await unlink(other);
  }
  const plan = await row(manager, id);
  assert.equal(plan.action, "install", plan.reason);
  const original = join(f.root, "outside.txt");
  await writeFile(original, "keep");
  await link(original, join(dir, "desktop/logs/latest"));
  await assert.rejects(manager.apply(plan), /链接/);
  assert.equal(f.runtime.records.has(id), false);
  assert.equal(await readFile(original, "utf8"), "keep");
  assert.equal((await readPackageInstalls(f.root)).community.has(id), false);
  await assert.rejects(readFile(join(dir, "index.ts")), {code:"ENOENT"});
});

test("社区独立子插件的运行路径在依次卸载子包和父包、重新安装父子包后留在原处", async t => {
  const f = await fixture(t), parent = f.plugin("canvas"), child = f.plugin("canvas/capture","1.0.0",{deps:{canvas:"1.0.0"}});
  child.release.runtimePaths = ["shots"];
  const entries = [parent.entry,child.entry];
  const install = async (id: string) => {
    const store = f.manager(entries), plan = await row(store,id);
    assert.equal(plan.action,"install",plan.reason);
    await store.apply(plan);
    assert.equal(f.runtime.records.get(id)?.status,"active");
  };
  await install(parent.entry.id);
  await install(child.entry.id);
  const base = join(f.root,"plugins/canvas"), shots = join(base,"sub/capture/shots");
  await mkdir(shots);
  const path = join(shots,"saved.png"), bytes = Buffer.from([137,80,78,71,45,255]);
  await writeFile(path,bytes);
  f.assets.clear();
  for (const id of [child.entry.id,parent.entry.id]) {
    const local = await installedCommunityPackages(f.runtime,[]), removal = await local.preview(id);
    assert.equal(removal.action,"uninstall",removal.reason);
    assert.equal(removal.removalBackup,undefined);
    await local.apply(id,removal.planKey);
    assert.equal(f.runtime.records.has(id),false);
    assert.deepEqual(await readFile(path),bytes);
  }
  await assert.rejects(readFile(join(base,"sub/capture/index.ts")),{code:"ENOENT"});
  await assert.rejects(readFile(join(base,"index.ts")),{code:"ENOENT"});
  await install(parent.entry.id);
  assert.deepEqual(await readFile(path),bytes);
  await install(child.entry.id);
  assert.deepEqual(await readFile(path),bytes);
  assert.deepEqual(f.downloads,[parent.release.assetUrl,child.release.assetUrl]);
});

test("社区运行路径只按旧版同摘要补审，禁止新版倒认旧目录或放行相似名称", async t => {
  const f = await fixture(t), id = "capture", runtimePaths = ["shots"];
  const old = f.plugin(id), next = f.plugin(id,"1.1.0");
  next.release.runtimePaths = runtimePaths;
  const install = f.manager([old.entry]);
  await install.apply(await row(install,id));
  const dir = join(f.root,"plugins",id);
  await mkdir(join(dir,"shots"));
  const shot = join(dir,"shots/image.png");
  const bytes = Buffer.from([137,80,78,71,0,255]);
  await writeFile(shot,bytes);
  const planFor = (previous: ReviewedCommunityRelease) =>
    f.manager([{...next.entry,verifiedReleases:[next.release,previous]}]);
  const preview = (manager: CommunityPackages) => manager.updatePlan(id,next.release.version);
  assert.equal((await preview(planFor(old.release))).action,null);
  assert.equal((await preview(planFor({...old.release,runtimePaths,sha256:"a".repeat(64)}))).action,null);
  const update = planFor({...old.release,runtimePaths});
  assert.equal((await row(update,id)).action,"installed");
  const plan = await preview(update);
  assert.equal(plan.action,"update",plan.reason);
  const revised = planFor({...old.release,runtimePaths:["shots","logs"]});
  assert.equal((await preview(revised)).action,"update");
  await assert.rejects(revised.applyUpdate({id,version:next.release.version,planKey:plan.planKey}),{status:409});
  const other = join(dir,"shots-old");
  await writeFile(other,"unknown");
  assert.equal((await preview(update)).action,null);
  await assert.rejects(update.applyUpdate({id,version:next.release.version,planKey:plan.planKey}),{status:409});
  assert.equal(await readFile(other,"utf8"),"unknown");
  await unlink(other);
  await writeFile(join(dir,"index.ts"),program + " // local code");
  assert.equal((await preview(update)).action,null);
  assert.deepEqual(f.downloads,[old.release.assetUrl]);
  await writeFile(join(dir,"index.ts"),program);
  const linked = join(dir,"shots/alias");
  await link(shot, linked);
  assert.equal((await preview(update)).action,null);
  await assert.rejects(update.applyUpdate({id,version:next.release.version,planKey:plan.planKey}), /链接/);
  await unlink(linked);
  assert.deepEqual(await readFile(shot),bytes);
  assert.equal(f.runtime.records.get(id)?.status,"active");
  await update.applyUpdate({id,version:next.release.version,planKey:(await preview(update)).planKey});
  assert.equal(f.runtime.records.get(id)?.manifest.version,next.release.version);
  assert.deepEqual(await readFile(shot),bytes);
  assert.deepEqual((await readPackageInstalls(f.root)).community.get(id)?.runtimePaths,runtimePaths);
  assert.equal((await row(f.manager([next.entry]),id)).action,"installed");
});

test("社区运行路径在旧包撤下后沿用安装回执，离线卸载重装仍保留两版资料", async t => {
  const f = await fixture(t), id = "capture", dir = join(f.root,"plugins",id);
  const old = f.plugin(id), next = f.plugin(id,"1.1.0");
  old.release.runtimePaths = ["shots"];
  next.release.runtimePaths = ["desktop/.user-data","desktop/window.json"];
  const install = f.manager([old.entry]);
  await install.apply(await row(install,id));
  await mkdir(join(dir,"shots"));
  const snapshot = join(dir,"shots/old.png");
  await writeFile(snapshot,"picture");
  const manager = f.manager([next.entry]);
  const plan = await manager.updatePlan(id,next.release.version);
  assert.equal(plan.action,"update",plan.reason);
  await manager.applyUpdate({id,version:next.release.version,planKey:plan.planKey});
  const receipt = (await readPackageInstalls(f.root)).community.get(id)!;
  assert.deepEqual(new Set(receipt.runtimePaths),new Set([...old.release.runtimePaths,...next.release.runtimePaths]));
  await mkdir(join(dir,"desktop/.user-data"),{recursive:true});
  const window = join(dir,"desktop/window.json"), profile = join(dir,"desktop/.user-data/session");
  await writeFile(window,'{"width":570}');
  await writeFile(profile,"profile");
  const verify = async () => {
    assert.equal(await readFile(snapshot,"utf8"),"picture");
    assert.equal(await readFile(window,"utf8"),'{"width":570}');
    assert.equal(await readFile(profile,"utf8"),"profile");
  };
  f.assets.clear();
  assert.equal((await row(f.manager([next.entry]),id)).action,"installed");
  const local = await installedCommunityPackages(f.runtime,[]);
  const removal = await local.preview(id);
  assert.equal(removal.action,"uninstall",removal.reason);
  assert.equal(removal.removalBackup,undefined);
  await local.apply(id,removal.planKey);
  await verify();
  assert.equal(f.runtime.records.has(id),false);
  await assert.rejects(readFile(join(dir,"index.ts")),{code:"ENOENT"});
  const repository = "https://github.com/different/capture";
  const other = f.manager([{...next.entry,repository,installation:repository,verifiedReleases:[{
    ...next.release, runtimePaths:receipt.runtimePaths, assetUrl:next.release.assetUrl.replace(next.entry.repository,repository),
  }]}]);
  assert.equal((await row(other,id)).action,"blocked");
  const reinstall = f.manager([next.entry]);
  const fresh = await row(reinstall,id);
  assert.equal(fresh.action,"install",fresh.reason);
  const receipts = join(f.root,"config/community-installs.json");
  const saved = await readFile(receipts);
  await writeFile(receipts, "invalid");
  assert.equal((await row(reinstall,id)).action,"blocked");
  await assert.rejects(reinstall.apply(fresh), {status:409});
  await verify();
  await writeFile(receipts,saved);
  await reinstall.apply(fresh);
  await verify();
  assert.equal(f.runtime.records.get(id)?.status,"active");
  assert.equal((await row(reinstall,id)).action,"installed");
  assert.deepEqual(f.downloads,[old.release.assetUrl,next.release.assetUrl]);
});

test("a cold-cache JSON conflict leaves the running community plugin and its dependencies undisturbed", async t => {
  const f = await fixture(t), id = "notes", file = "editor-options.json";
  const old = f.plugin(id, "1.0.0", {extra:{[file]:'{"font":"A"}'}});
  const next = f.plugin(id, "1.1.0", {extra:{[file]:'{"font":{"family":"B"}}'}});
  old.release.mutableJson = [file];
  next.release.mutableJson = [file];
  const install = f.manager([old.entry]);
  await install.apply(await row(install, id));
  const original = await readPackageInstalls(f.root);
  const path = join(f.root, "plugins", id, file), local = '{ "font":"custom" }';
  await writeFile(path, local);
  const manager = f.manager([{...next.entry, verifiedReleases:[next.release, old.release]}]);
  const plan = await manager.updatePlan(id, next.release.version);
  assert.equal(plan.action, "update", plan.reason);
  assert.deepEqual(f.downloads, [old.release.assetUrl]);
  const stop = t.mock.method(f.runtime, "stop");
  await assert.rejects(manager.applyUpdate({id, version:next.release.version, planKey:plan.planKey}), /冲突.*editor-options\.json/);
  assert.equal(stop.mock.callCount(), 0);
  assert.equal(f.runtime.records.get(id)!.status, "active");
  assert.equal(await readFile(path, "utf8"), local);
  assert.deepEqual(await readPackageInstalls(f.root), original);
  assert.deepEqual(f.downloads, [old.release.assetUrl, next.release.assetUrl]);
  assert.equal((await manager.updatePlan(id, next.release.version)).action, null);
});

test("an exact community review can supplement a legacy receipt and the new receipt survives a delisted old version", async t => {
  const f = await fixture(t), id = "notes", name = "editor-options.json", mutableJson = [name];
  const archive = (version: string, defaults: object) =>
    f.plugin(id, version, {extra:{[name]:JSON.stringify(defaults)}});
  const old = archive("1.0.0", {font:"A", size:10});
  const install = f.manager([old.entry]);
  await install.apply(await row(install, id));
  const receipt = async () => (await readPackageInstalls(f.root)).community.get(id)!;
  assert.equal((await receipt()).mutableJson, undefined);
  const path = join(f.root, "plugins", id, name);
  await writeFile(path, JSON.stringify({font:"custom", size:10}));
  const next = archive("1.1.0", {font:"B", size:12, wrap:true});
  next.release.mutableJson = mutableJson;
  const reviews = (previous: ReviewedCommunityRelease) =>
    f.manager([{...next.entry, verifiedReleases:[next.release, previous]}]);
  const update = async (manager: CommunityPackages) => manager.updatePlan(id, next.release.version);
  assert.equal((await update(reviews(old.release))).planKey, "");
  assert.equal((await update(reviews({...old.release, sha256:"f".repeat(64), mutableJson}))).planKey, "");
  const manager = reviews({...old.release, mutableJson});
  assert.equal((await row(manager, id)).action, "installed");
  const plan = await update(manager);
  assert.equal(plan.action, "update", plan.reason);
  const entryPoint = join(f.root, "plugins", id, "index.ts");
  await writeFile(entryPoint, program + " // locally edited");
  assert.equal((await update(manager)).planKey, "");
  await writeFile(entryPoint, program);
  const edited = {font:"revised", size:10};
  await writeFile(path, JSON.stringify(edited));
  await assert.rejects(manager.applyUpdate({id, version:next.release.version, planKey:plan.planKey}), {status:409});
  assert.deepEqual(f.downloads, [old.release.assetUrl]);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), edited);
  const refreshed = await update(manager);
  assert.equal(refreshed.action, "update", refreshed.reason);
  await manager.applyUpdate({id, version:next.release.version, planKey:refreshed.planKey});
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {font:"revised", size:12, wrap:true});
  assert.deepEqual((await receipt()).mutableJson, mutableJson);
  assert.equal((await receipt()).sha256, next.release.sha256);
  const later = archive("1.2.0", {font:"C", size:14, wrap:true});
  later.release.mutableJson = mutableJson;
  const revoked = f.manager([{...later.entry, verifiedReleases:[later.release, {...next.release, mutableJson:[]}]}]);
  assert.equal((await revoked.updatePlan(id, later.release.version)).planKey, "");
  const latest = f.manager([later.entry]);
  const again = await latest.updatePlan(id, later.release.version);
  assert.equal(again.action, "update", again.reason);
  await latest.applyUpdate({id, version:later.release.version, planKey:again.planKey});
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {font:"revised", size:14, wrap:true});
  assert.deepEqual(f.downloads, [old.release.assetUrl, next.release.assetUrl, later.release.assetUrl]);
});

test("pin a dependency's reviewed version; reuse or explicitly enable it and restore its old state after failed activation", async t => {
  const f = await fixture(t), base = f.plugin("test-provider"), newer = f.plugin("test-provider","1.1.0");
  const child = f.plugin("test-provider/child","1.0.0",{deps:{"test-provider":"1.0.0"},source:'export function apply(){throw Error("fixture activation")}'});
  base.entry.verifiedReleases!.push(newer.release);
  const manager = f.manager([base.entry, child.entry]);
  const fresh = await row(manager,child.entry.id);
  assert.deepEqual(fresh.steps.map(s => [s.id,s.version,s.action]), [["test-provider","1.0.0","install"],[child.entry.id,"1.0.0","install"]]);
  await assert.rejects(manager.apply(fresh), (e:any) => /fixture activation/.test(e.message) && e.rolledBack.length === 2);
  assert.equal(f.runtime.records.has("test-provider"),false);
  await assert.rejects(readFile(join(f.root,"plugins/test-provider/plugin.yaml")), {code:"ENOENT"});
  const oldOnly = f.manager([{...base.entry,verifiedReleases:[base.release]},child.entry]);
  await oldOnly.apply(await row(oldOnly,"test-provider"));
  assert.equal((await row(manager,child.entry.id)).steps[0].action,"reuse");
  const future = f.manager([{...base.entry, verifiedReleases:[{...base.release, hostRange:"9.0.0"}]}, child.entry]);
  assert.equal((await row(future, child.entry.id)).action, "blocked");
  assert.equal((await row(future, base.entry.id)).action, "installed");
  await f.runtime.action("test-provider","stop");
  const stopped = await row(manager,child.entry.id);
  assert.equal(stopped.steps[0].action,"enable");
  await assert.rejects(manager.apply(stopped), /fixture activation/);
  assert.equal(f.runtime.pluginState.enabled("test-provider"),false);
  assert.equal(f.runtime.records.get("test-provider").status,"stopped");
  assert.equal(f.runtime.records.has(child.entry.id),false);
});

test("a community parent floor belongs to its reviewed child release and leaves other dependencies pinned", async t => {
  const f = await fixture(t);
  const parent = f.plugin("paint"), newerParent = f.plugin("paint", "1.1.0");
  const helper = f.plugin("colors"), newerHelper = f.plugin("colors", "1.1.0");
  const deps = {paint:"1.0.0", colors:"1.0.0"};
  const child = f.plugin("paint/brush", "1.0.0", {deps});
  const next = f.plugin("paint/brush", "1.1.0", {deps});
  const minimum = { ...child.release, parentCompatibility:"minimum" as const };
  const nextMinimum = { ...next.release, parentCompatibility:"minimum" as const };
  const parents = {...parent.entry,verifiedReleases:[parent.release, newerParent.release]};
  const helpers = {...helper.entry,verifiedReleases:[helper.release, newerHelper.release]};
  const store = (releases: ReviewedCommunityRelease[]) => f.manager([parents,helpers,{...child.entry,verifiedReleases:releases}]);
  const exact = await row(store([child.release]),child.entry.id);
  assert.equal(exact.steps.find(s => s.id === "paint")?.version, "1.0.0");
  const manager = store([minimum]);
  const fresh = await row(manager,child.entry.id);
  assert.equal(fresh.steps.find(s => s.id === "paint")?.version, "1.1.0");
  assert.equal(fresh.steps.find(s => s.id === "colors")?.version, "1.0.0");
  await manager.apply(fresh);
  const receipts = JSON.parse(await readFile(join(f.root,"config/community-installs.json"),"utf8"));
  assert.deepEqual(receipts.installs.find((r: any) => r.id === child.entry.id).dependencyVersions,deps);
  const strictNext = store([minimum,next.release]);
  assert.equal((await strictNext.updatePlan(child.entry.id, next.release.version)).planKey,"");
  const higherFloor = store([minimum,{...nextMinimum,dependencies:{...deps,paint:"1.2.0"}}]);
  const tooOld = await higherFloor.updatePlan(child.entry.id,next.release.version);
  assert.equal(tooOld.planKey,"");
  assert.match(tooOld.reason,/请先升级.*1\.2\.0 或更高版本/);
  const allowed = store([minimum,nextMinimum]);
  const plan = await allowed.updatePlan(child.entry.id,next.release.version);
  assert.equal(plan.action,"update",plan.reason);
  assert.equal(plan.steps.find(s => s.id === "paint")?.action,"reuse");
  await allowed.applyUpdate({id:child.entry.id,version:next.release.version,planKey:plan.planKey});
  assert.equal(f.runtime.records.get(child.entry.id)?.manifest.version,next.release.version);
  assert.equal((await allowed.updatePlan("colors",newerHelper.release.version)).planKey,"");
});

test("an uncached online official parent is offered on a clean target and checks remnants using its reviewed inventory", async t => {
  const f = await fixture(t);
  const parent = f.plugin("surf","1.0.0",{extra:{"vendor/library.txt":"library"}});
  const child = f.plugin("surf/wave","1.0.0",{deps:{surf:"1.0.0"}});
  const inventory = Buffer.from(JSON.stringify({format:1,files:parent.files.map(({path,bytes}) =>
    ({path,size:bytes.length,sha256:hash(bytes)}))}));
  let inventoryReads = 0;
  const entry = {...parent.entry,parentId:null,requiredPlugins:[],preserve:["vendor/local.db"],
    verifiedReleases:[{...parent.release,platform:process.platform,arch:process.arch,inventorySha256:hash(inventory)}],
    readInventory:async (sha: string) => { assert.equal(sha,hash(inventory)); inventoryReads++;return inventory; }};
  const store = new CommunityPackages(f.runtime,[child.entry],[entry]);
  const fresh = await row(store,child.entry.id);
  assert.equal(fresh.action,"install",fresh.reason);
  assert.deepEqual(fresh.steps.map(s=>s.id),["surf","surf/wave"]);
  assert.equal(inventoryReads,0); assert.deepEqual(f.downloads,[]);
  const vendor = join(f.root,"plugins/surf/vendor");
  await mkdir(vendor,{recursive:true});
  await writeFile(join(vendor,"local.db"),"user data");
  await writeFile(join(vendor,"unknown.ts"),"custom file");
  assert.equal((await row(store,child.entry.id)).action,"blocked");
  assert.equal(await readFile(join(vendor,"unknown.ts"),"utf8"),"custom file");
  assert.deepEqual(f.downloads,[]);
  await unlink(join(vendor,"unknown.ts"));
  const allowed = await row(store,child.entry.id);
  assert.equal(allowed.action,"install",allowed.reason);
  assert.ok(inventoryReads > 0);
  await store.apply(allowed);
  assert.equal(f.runtime.records.get(child.entry.id)?.status,"active");
  assert.equal(await readFile(join(vendor,"local.db"),"utf8"),"user data");
});

test("a reviewed bundled child is activated and identified without taking another plugin's directory", async t => {
  const f = await fixture(t);
  const bundle = f.plugin("studio-tools", "1.0.0", {children:["studio-tools/brush"], manifest:{sub:["brush"]}, extra:{
    "sub/brush/plugin.yaml":JSON.stringify({id:"brush",name:"Brush",description:"fixture",version:"0.3.0"}),
    "sub/brush/index.ts":program,
  }});
  const manager = f.manager([bundle.entry]);
  await manager.apply(await row(manager, bundle.entry.id));
  assert.equal(f.runtime.records.get("studio-tools/brush").status, "active");
  assert.equal((await row(manager, bundle.entry.id)).action, "installed");
  await assert.rejects(manager.apply({id:"studio-tools/brush",action:"install",planKey:"unknown"}));
});

test("corrupt bytes and identity or undeclared child mismatches fail before a dependency is installed", async t => {
  const f = await fixture(t), base = f.plugin("library"), deps = {library:"1.0.0"};
  const bad = f.plugin("bad","1.0.0",{deps}), packed = Buffer.from(bad.packed);
  packed[0] ^= 0xff; f.assets.set(bad.release.assetUrl, packed);
  const wrong = f.plugin("wrong","1.0.0",{deps,manifest:{id:"something-else"}});
  const extra = f.plugin("extra","1.0.0",{deps,extra:{"sub/shadow/index.ts":program}});
  for (const target of [bad,wrong,extra]) {
    const manager = f.manager([base.entry,target.entry]);
    await assert.rejects(manager.apply(await row(manager,target.entry.id)), (e:any) =>
      /SHA-256|插件清单|子插件文件/.test(e.message) && e.rolledBack.length === 0);
    assert.equal(f.runtime.records.size,0);
    await assert.rejects(readFile(join(f.root,"plugins/library/plugin.yaml")), {code:"ENOENT"});
  }
});

test("community removal rechecks bundled dependencies, unknown files and receipt failures without losing the running program", async t => {
  const f = await fixture(t), id = "ink", child = "ink/brush";
  const bundle = f.plugin(id, "1.0.0", {children:[child], extra:{
    "sub/brush/plugin.yaml":JSON.stringify({id:"brush",name:"画笔",description:"fixture",version:"0.1.0"}),
    "sub/brush/index.ts":program,
  }});
  const consumer = f.plugin("drawing", "1.0.0", {deps:{[child]:"0.1.0"}});
  const store = f.manager([bundle.entry]);
  await store.apply(await row(store,id));
  const local = () => installedCommunityPackages(f.runtime, [bundle.entry, consumer.entry]);
  const plan = await (await local()).preview(id);
  assert.deepEqual(plan.bundledPlugins,[{id:child,name:"画笔"}]);
  assert.equal(plan.action,"uninstall",plan.reason);

  const dir = join(f.root,"plugins",id);
  const orphan = join(dir,"sub","old");
  await mkdir(orphan,{recursive:true});
  await writeFile(join(orphan,"custom.ts"),"user script");
  await assert.rejects((await local()).apply(id,plan.planKey), /状态已变化/);
  assert.ok((await (await local()).preview(id)).removalBackup);
  assert.equal(await readFile(join(orphan,"custom.ts"),"utf8"),"user script");
  await unlink(join(orphan,"custom.ts"));
  await writeFile(join(orphan,"plugin.yaml"),"id: old");
  assert.deepEqual((await (await local()).preview(id)).removalBackup?.extraPlugins,[{id:"ink/old",name:"ink/old"}]);
  await unlink(join(orphan,"plugin.yaml"));
  await mkdir(join(orphan,"data"));
  await writeFile(join(orphan,"data","art"), "keep");

  const other = join(f.root,"plugins","drawing");
  await mkdir(other);
  for (const file of consumer.files) await writeFile(join(other,file.path),file.bytes);
  await f.runtime.loadPath("drawing");
  assert.match((await (await local()).preview(id)).reason, /drawing/);
  await f.runtime.stop("drawing");
  f.runtime.records.delete("drawing");

  const receiptPath = join(f.root,"config/community-installs.json");
  const original = JSON.parse(await readFile(receiptPath,"utf8"));
  // Change the receipt between confirmation and commit. The package transaction must restore
  // its own files and running children, without overwriting a concurrent installation record.
  const changed = structuredClone(original);
  changed.installs[0].sha256 = "f".repeat(64);
  const stop = f.runtime.stop.bind(f.runtime);
  t.mock.method(f.runtime,"stop",async (...args:Parameters<typeof stop>) => {
    await stop(...args);
    if (args[0] === id) await writeFile(receiptPath, JSON.stringify(changed));
  });
  await assert.rejects((await local()).apply(id,plan.planKey), /安装记录已变化/);
  assert.deepEqual(JSON.parse(await readFile(receiptPath,"utf8")),changed);
  assert.equal(f.runtime.records.get(id)?.status,"active");
  assert.equal(f.runtime.records.get(child)?.status,"active");
  for (const file of bundle.files) assert.deepEqual(await readFile(join(dir,file.path)), file.bytes);
  t.mock.restoreAll();
  await writeFile(receiptPath,JSON.stringify(original));
  await (await local()).apply(id,plan.planKey);
  assert.equal((JSON.parse(await readFile(receiptPath,"utf8"))).installs.length,0);
  assert.equal(await readFile(join(orphan,"data","art"),"utf8"),"keep");
});

test("package removal respects the runtime's global and subtree service providers", async t => {
  const f = await fixture(t);
  const provide = (name:string) => `export function apply(ctx){ctx.provide(${JSON.stringify(name)},true)}`;
  const bundle = f.plugin("canvas", "1.0.0", {children:["canvas/brush"], source:provide("artboard"), extra:{
    "sub/brush/plugin.yaml":JSON.stringify({id:"brush",name:"Brush",description:"fixture",version:"0.1.0"}),
    "sub/brush/index.ts":provide("pigment"),
  }});
  const store = f.manager([bundle.entry]);
  await store.apply(await row(store,"canvas"));
  const installLocal = async (p:ReturnType<typeof f.plugin>) => {
    const dir = join(f.root,"plugins",p.entry.id);
    await mkdir(dir);
    for (const file of p.files) await writeFile(join(dir,file.path),file.bytes);
    assert.equal((await f.runtime.loadPath(p.entry.id)).status,"active");
  };
  await installLocal(f.plugin("palette","1.0.0",{source:provide("pigment")}));
  await installLocal(f.plugin("portrait","1.0.0",{manifest:{depends:["pigment"]}}));
  const local = await installedCommunityPackages(f.runtime, [bundle.entry]);
  assert.equal((await local.preview("canvas")).action,"uninstall");
  await installLocal(f.plugin("landscape","1.0.0",{manifest:{depends:["artboard"]}}));
  const blocked = await local.preview("canvas");
  assert.equal(blocked.action,null);
  assert.match(blocked.reason,/landscape/);
  assert.doesNotMatch(blocked.reason,/portrait/);
});

test("Windows sharing violations on a program file or installation receipt roll back a community removal",
  {skip:process.platform !== "win32"}, async t => {
  const f = await fixture(t), addon = f.plugin("paint");
  const store = f.manager([addon.entry]);
  await store.apply(await row(store,"paint"));
  const local = await installedCommunityPackages(f.runtime,[addon.entry]);
  const plan = await local.preview("paint");
  const dir = join(f.root,"plugins/paint"), receipts = join(f.root,"config/community-installs.json");
  const original = await readFile(receipts);
  await writeFile(join(dir,"settings.json"), '{"ink":"blue"}');
  for (const file of [join(dir,"index.ts"), receipts]) {
    const lock = spawn("powershell.exe", ["-NoProfile","-NonInteractive","-Command",
      "$ErrorActionPreference='Stop'; $f=[IO.File]::Open($env:WHALE_TEST_LOCK,'Open','Read','Read'); " +
      "try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() } finally { $f.Dispose() }"],
      {env:{...process.env,WHALE_TEST_LOCK:file},windowsHide:true});
    const closed = once(lock,"exit");
    try {
      const ready = await Promise.race([once(lock.stdout,"data").then(([chunk]) => String(chunk).trim()), closed.then(() => "")]);
      assert.equal(ready,"locked");
      await assert.rejects(local.apply("paint",plan.planKey), /EPERM|EBUSY|EACCES/);
      assert.equal(f.runtime.records.get("paint").status,"active");
      assert.deepEqual(await readFile(receipts),original);
      for (const programFile of addon.files) assert.deepEqual(await readFile(join(dir,programFile.path)),programFile.bytes);
      assert.equal(await readFile(join(dir,"settings.json"),"utf8"),'{"ink":"blue"}');
    } finally {
      lock.stdin.end("\n");
      await closed;
    }
  }
  await local.apply("paint",plan.planKey);
});
