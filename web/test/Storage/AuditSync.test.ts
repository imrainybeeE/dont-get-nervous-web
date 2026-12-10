import { Device, Sample, blobText } from "./TestSupport.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { SyncEngine } from "../../src/Storage/SyncEngine.ts";
import { SyncDatabase } from "../../src/Storage/SyncDatabase.ts";
import { RecordKind } from "../../src/Storage/SyncedModel.ts";
import { SyncTime } from "../../src/Storage/Values.ts";
import type { RemoteFile } from "../../src/Storage/Types.ts";
import { expect, test } from "vitest";
function gate(){let release!:()=>void, entered!:()=>void;const wait=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>entered=r);return {ready,release,hook:async()=>{entered();await wait}}}
const engine=(d:Device,r:InMemoryRemoteStore,id="student@example.com")=>new SyncEngine({container:d.container,remote:r,audioStore:d.audio,accountID:id});
const make=async(d:Device)=>(await d.scripts.create({title:"Synthetic",body:"Hello world."})).script;
const decode=(x:Uint8Array|undefined): {kind:string; id:string; updatedAt:string; payload:Record<string,unknown>}=>JSON.parse(new TextDecoder().decode(x));
const encode=(x:unknown)=>new TextEncoder().encode(JSON.stringify(x));
class SnapshotRemote extends InMemoryRemoteStore{
 downloadGate:ReturnType<typeof gate>|undefined;
 changesGate:ReturnType<typeof gate>|undefined;
 override async download(f:RemoteFile){const data=await super.download(f);const g=this.downloadGate;this.downloadGate=undefined;if(g)await g.hook();return data}
 override async changes(t:string|undefined){const value=await super.changes(t);const g=this.changesGate;this.changesGate=undefined;if(g)await g.hook();return value}
}


test("duplicate", async () => {
 const r=new InMemoryRemoteStore(), d=await Device.make(r), s=await make(d), g=gate();
 r.beforeNext("upload",g.hook);const a=d.sync.syncNow();await g.ready;const b=engine(d,r).syncNow();await Promise.race([b,new Promise(resolve=>setTimeout(resolve,100))]);g.release();await Promise.all([a,b]);
 expect(r.allFiles.filter(f=>f.name===RecordKind.fileName("script",s.id))).toHaveLength(1);
})

test("stale cursor", async () => {
 const a=new SnapshotRemote(),b=new InMemoryRemoteStore(),d=await Device.make(a),seed=await Device.make(a);
 await make(seed);await make(seed);await make(seed);await seed.sync.syncNow();
 const g=gate();a.changesGate=g;const old=Promise.allSettled([d.sync.syncNow()]);await g.ready;
 const target=engine(d,b,"other@example.com");const db=new SyncDatabase(d.container);
 try {await expect(target.syncNow()).rejects.toMatchObject({reason:{kind:"notSignedIn"}})} finally {g.release()}
 expect(await old).toMatchObject([{status:"rejected",reason:{reason:{kind:"notSignedIn"}}}]);
 expect(await db.value(SyncEngine.changesTokenKey)).toBeUndefined();expect(b.allFiles).toHaveLength(0);
 const pending=await target.prepareAccount();if(pending.kind!=="accountMismatch")throw new Error("Expected an account switch");
 await target.moveAccount(pending.confirmation);await target.syncNow();
 expect(await db.value(SyncEngine.changesTokenKey)).toBe("0");expect(b.allFiles).toHaveLength(0);
})

test("restore race", async () => {
 const r=new InMemoryRemoteStore(),a=await Device.make(r),b=await Device.make(r),s=await make(a),{detail,report}=Sample.take(s,new Date());
 await a.takes.save(detail,report,Sample.audioFile("recording"));
 await a.settings.update(x=>{x.recordings.clearDeletedAfterDays=undefined});
 await a.sync.syncNow();await b.sync.syncNow();
 await a.scripts.delete(s.id);await a.sync.syncNow();await b.sync.syncNow();
 await b.scripts.restore(s.id);
 await a.settings.update(x=>{x.recordings.clearDeletedAfterDays=0});
 // Push first reads metadata for the purged take. The restore is committed remotely after A's pull/purge.
 r.beforeNext("metadata",async()=>{await b.sync.syncNow()});
 await a.sync.syncNow();await a.sync.syncNow();await b.sync.syncNow();
 expect((await a.scripts.script(s.id))?.deletedAt).toBeUndefined(); expect(r.allFiles.some(f=>f.properties.kind==="audio")).toBe(true); expect((await a.takes.takes(s.id))[0]?.hasAudio).toBe(true);
})

test("failed pull", async () => {
 const r=new InMemoryRemoteStore(),a=await Device.make(r),s=await make(a);await a.sync.syncNow();
 const b=await Device.make(r);await b.sync.syncNow();await b.scripts.update(s.id,{body:"local offline change"});
 // Forget remote IDs as on switching Drive; existing target record is newer.
 await a.scripts.update(s.id,{body:"remote newer"});await a.setScriptUpdatedAt(new Date("2090-01-01T00:00:00Z"),s.id);await a.sync.syncNow();
 await new SyncDatabase(b.container).resetRemoteState();
 r.beforeNext("download",async()=>{throw new Error("temporary download failure")});
 const result=await b.sync.syncNow();
 expect(result.errors).toBe(1); expect(r.allFiles).toHaveLength(1); expect(decode(r.content(r.allFiles[0]!.name)).payload.body).toBe("remote newer");
})

test("late audio", async () => {
 const r=new SnapshotRemote(),a=await Device.make(r),b=await Device.make(r),s=await make(a),{detail,report}=Sample.take(s,new Date("2026-12-11T00:00:00Z"));
 await a.takes.save(detail,report,Sample.audioFile("recording"));await a.sync.syncNow();await b.sync.syncNow();
 const name=(await a.takes.detail(detail.id))!.audioFileName!;const g=gate();r.downloadGate=g;
 const pending=b.sync.ensureAudio(detail.id);await g.ready;await a.takes.delete(detail.id);await a.takes.purgeDeletedRecordings(new Date(Date.now()+10000));await a.sync.syncNow();await b.sync.syncNow();
 g.release();const [result]=await Promise.allSettled([pending]);const ref=await new SyncDatabase(b.container).audioReference(detail.id);
 expect(result?.status).toBe("rejected"); expect(ref?.remoteFileID).toBeUndefined(); expect(await b.audio.fileExists(name)).toBe(false);
})

test("mismatched audio", async () => {
 const r=new InMemoryRemoteStore(),a=await Device.make(r),b=await Device.make(r),s=await make(a),{detail,report}=Sample.take(s,new Date("2026-12-11T00:00:00Z"));
 await a.takes.save(detail,report,Sample.audioFile("correct"));await a.sync.syncNow();
 await r.upload("audio-not-the-named-file.m4a",new TextEncoder().encode("wrong"),"audio/mp4",{kind:"audio",id:detail.id.toLowerCase()},undefined);
 await b.sync.syncNow();
 expect(await blobText(await b.sync.ensureAudio(detail.id))).toBe("correct");
})

test("mismatch envelope", async () => {
 const r=new InMemoryRemoteStore(),a=await Device.make(r),s=await make(a),other=await make(a);await a.sync.syncNow();
 const file=r.allFiles.find(f=>f.name===RecordKind.fileName("script",s.id))!,env=decode(r.content(file.name));env.id=other.id;env.payload.body="wrong target";env.updatedAt="2090-01-01T00:00:00.000Z";
 await r.upload(file.name,encode(env),"application/json",{...file.properties,updatedAt:env.updatedAt},file);
 const b=await Device.make(r);const result=await b.sync.syncNow();
 expect(result.errors).toBeGreaterThan(0); expect((await b.scripts.script(other.id))?.script.body).toBe("Hello world."); expect((await b.scriptRecord(other.id)).remoteFileID).not.toBe(file.id);
})

test("canonical tie", async () => {
 const r=new InMemoryRemoteStore(),a=await Device.make(r),s=await make(a);await a.scripts.update(s.id,{title:"Café"});
 await a.container.withContext(["script"],"readwrite",async c=>{const v=(await c.get("script",s.id))!;v.createdAt=new Date("2026-12-11T00:00:00Z");await c.put("script",v)});await a.sync.syncNow();
 const file=r.allFiles[0]!,env=decode(r.content(file.name));env.payload.title="Cafe\u0301";
 await r.upload(file.name,encode(env),"application/json",file.properties,file);
 await a.setScriptNeedsUpload(true,s.id);const result=await a.sync.syncNow();
 expect(result.pushed).toBe(0); expect(SyncTime.text((await a.scriptRecord(s.id)).updatedAt)).toBe(env.updatedAt);
})

test("unsupported audio", async () => {
 const r=new InMemoryRemoteStore(),a=await Device.make(r),b=await Device.make(r),s=await make(a),{detail,report}=Sample.take(s,new Date());
 await a.takes.save(detail,report,Sample.audioFile());await a.sync.syncNow();const file=r.allFiles.find(f=>f.properties.kind==="take")!;const env=decode(r.content(file.name));env.payload.audioFileName=detail.id.toLowerCase()+".webm";await r.upload(file.name,encode(env),"application/json",file.properties,file);const audio=r.allFiles.find(f=>f.properties.kind==="audio")!;await r.upload("audio-"+env.payload.audioFileName,encode("synthetic"),"application/octet-stream",audio.properties,audio);const before=r.allFiles.some(f=>f.properties.kind==="audio");await b.sync.syncNow();
 expect(before).toBe(true); expect(r.allFiles.some(f=>f.properties.kind==="audio")).toBe(true);
})

test("a first sync lists Drive the same number of times however many records are new", async () => {
  class CountingRemote extends InMemoryRemoteStore {
    lists = 0;
    override async list(): Promise<RemoteFile[]> { this.lists += 1; return super.list(); }
  }
  const listsFor = async (records: number): Promise<number> => {
    const remote = new CountingRemote();
    const device = await Device.make(remote);
    for (let i = 0; i < records; i++) await make(device);
    await device.sync.syncNow();
    expect(remote.allFiles.filter((file) => file.properties.kind === "script")).toHaveLength(records);
    return remote.lists;
  };
  expect(await listsFor(5)).toBe(await listsFor(1));
});
