import { afterEach, expect, test, vi } from "vitest";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { ScriptTrackers, type RecognitionRequest, type TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { ContextualStrings, FileSpeechSource, LiveSpeechSource, SpeechModels, TakeAudio, TakePlayer } from "../../src/SpeechIO/index.ts";
import { TranscriptMapping } from "../../src/SpeechIO/TranscriptMapping.ts";
import { browserSpeechPlatform } from "../../src/SpeechIO/SpeechPlatform.ts";
import { FakeAudioContext, FakeBrowser, FakeStream } from "./FakeBrowser.ts";

const request: RecognitionRequest = { language: "en", localeIdentifier: "en-GB", contextualStrings: ["Aisyah"] };
const file = new Blob(["tone:2"], { type: "audio/mp4" });
function deferred<T>() {
  let resolve: (value: T) => void = () => { throw new Error("Promise not initialized."); };
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function collect(stream: AsyncIterable<TranscriptEvent>, ingest?: (event: TranscriptEvent) => void) {
  const events: TranscriptEvent[] = [];
  const done = (async () => { for await (const event of stream) { events.push(event); ingest?.(event); } })();
  void done.catch(() => {});
  return { events, done };
}
afterEach(() => vi.useRealTimers());

test("withdrawn hypothesis cannot corrupt real tracker grades", async () => {
  const b = new FakeBrowser();
  const s = new LiveSpeechSource({ platform: b.platform });
  const tracker = ScriptTrackers.make(new ScriptDocument("red green blue yellow orange purple red green blue black white gray", "en"), "verbatim");
  const {done} = collect(await s.start(request), e => tracker.ingest(e));
  b.now = .5; b.recognition.results([{transcript:"red green blue yellow"}]);
  b.now = 1; b.recognition.results([{transcript:"yellow orange",isFinal:true,confidence:.95},{transcript:"purple red green"}]);
  b.now = 2; b.recognition.results([{transcript:"yellow orange",isFinal:true,confidence:.95},{transcript:"purple red green",isFinal:true,confidence:.95}]);
  b.now = 3; await s.stop(); await done;
  expect(tracker.snapshot.committedStatuses.map(x=>x.kind)).toEqual(["skipped","skipped","skipped",...Array(5).fill("correct"),...Array(4).fill("pending")]);
});

test("stop releases late permission and cancels deferred availability", async () => {
  const b = new FakeBrowser(); const permission = deferred<FakeStream>();
  const s = new LiveSpeechSource({platform:{...b.platform,getUserMedia:()=>permission.promise}});
  const pending = s.start(request); void pending.catch(()=>{});
  await flush(); // Recognition privacy preflight now runs before the microphone is requested.
  await s.stop(); const stream = new FakeStream(); permission.resolve(stream); await flush();
  const first = {stopped:stream.track.stopped, recognitions:b.recognitions.length};
  if(b.recognitions.length) await s.stop();
  const b2 = new FakeBrowser(); const availability = deferred<"available">();
  const recognition = b2.platform.recognition!;
  recognition.available = () => availability.promise;
  const s2 = new LiveSpeechSource({platform:b2.platform});
  const pending2 = s2.start(request); void pending2.catch(()=>{});
  await flush(); await s2.stop(); const released = b2.streams.length === 0;
  availability.resolve("available"); await flush();
  if(b2.recognitions.length) await s2.stop();
  expect([first,released]).toEqual([{stopped:true,recognitions:0},true]);
});

test("file rejects concurrent starts and cancels deferred decode", async () => {
  const b = new FakeBrowser(); const s = new FileSpeechSource(file,{platform:b.platform});
  const first = collect(await s.start(request));
  const second = await s.start(request).then(x=>({stream:x}),()=>({stream:undefined}));
  if(second.stream) collect(second.stream);
  await s.stop(); void first.done.catch(()=>{});
  const allClosed = b.contexts.every(c=>c.closed);
  const b2 = new FakeBrowser(); const gate = deferred<Awaited<ReturnType<FakeAudioContext["decodeAudioData"]>>>();
  const c = new FakeAudioContext(b2); const buffer = await c.decodeAudioData(await file.arrayBuffer());
  c.decodeAudioData = ()=>gate.promise;
  const s2 = new FileSpeechSource(file,{platform:{...b2.platform,makeAudioContext:()=>c}});
  const pending = s2.start(request); void pending.catch(()=>{});
  await flush(); await s2.stop(); gate.resolve(buffer); await flush();
  const noStart = b2.recognitions.length === 0;
  if(!noStart) await s2.stop();
  expect([second.stream===undefined,allClosed,c.closed,noStart]).toEqual([true,true,true,true]);
});

test("delayed finals stay within live and file duration", async () => {
  const b = new FakeBrowser(); const s = new LiveSpeechSource({platform:b.platform}); const live=collect(await s.start(request));
  b.now=10; b.recognition.onStop=()=>{ b.now=12; b.recognition.results([{transcript:"hello",isFinal:true}]); b.recognition.end(); };
  await s.stop(); await live.done;
  const f = new FakeBrowser(); const fs = new FileSpeechSource(file,{platform:f.platform}); const recorded=collect(await fs.start(request));
  const c=f.contexts[0]!; c.currentTime=2; f.recognition.onStop=()=>{ c.currentTime=3; f.recognition.results([{transcript:"hello",isFinal:true}]); f.recognition.end(); };
  c.sources[0]!.onended?.(); await recorded.done;
  expect([live.events.find(e=>e.kind==="final")?.at,recorded.events.find(e=>e.kind==="final")?.at]).toEqual([10,2]);
});

test("repeated stop after recognition error waits for recording write", async () => {
  const b=new FakeBrowser(); const s=new LiveSpeechSource({platform:b.platform}); const gate=deferred<void>(); let written=false;
  const c=collect(await s.start({...request,recording:{write:async()=>{await gate.promise;written=true;}}}));
  b.recognition.error("network"); const a=s.stop(), z=s.stop(); let returned=false; void z.then(()=>{returned=true;});
  await flush(); const early=returned; gate.resolve(); await Promise.all([a,z]); await c.done.catch(()=>{}); await flush();
  expect([a===z,early,written,b.streams[0]?.track.stopped]).toEqual([true,false,true,true]);
});

test("undecodable audio reports specific error in all three paths", async () => {
  const b=new FakeBrowser(); const caf=new Blob(["caff"],{type:"audio/mp4"});
  const platform={...b.platform,makeAudioElement:(url:string)=>{const el=b.platform.makeAudioElement(url); queueMicrotask(()=>el.onerror?.()); el.onloadedmetadata=null; return el;}};
  // Metadata failure must precede the fake's queued successful metadata event.
  const failing={...platform,makeAudioElement:(url:string)=>{const el=b.platform.makeAudioElement(url); return new Proxy(el,{set(target,key,value){if(key==="onloadedmetadata" && value) {queueMicrotask(()=>target.onerror?.());return true;}return Reflect.set(target,key,value);}});}};
  const errors=await Promise.all([TakeAudio.duration(caf,b.platform),new FileSpeechSource(caf,{platform:b.platform}).start(request),TakePlayer.load(caf,failing)].map(p=>p.catch(e=>e)));
  expect(errors.map(e=>e.reason?.kind)).toEqual(["undecodableRecording","undecodableRecording","undecodableRecording"]);
});

test("muted track reports recording unavailable without ending speech", async () => {
  const b=new FakeBrowser(); const warnings:unknown[]=[]; const s=new LiveSpeechSource({platform:b.platform,onRecordingUnavailable:e=>warnings.push(e)});
  let writes=0; const c=collect(await s.start({...request,recording:{write:async()=>{writes++;}}}));
  const track=b.streams[0]!.track; Object.assign(track,{muted:true}); (track as typeof track & {onmute?:()=>void}).onmute?.();
  b.recognition.results([{transcript:"hello",isFinal:true}]); await s.stop(); await c.done;
  expect([warnings.length,writes,c.events.some(e=>e.kind==="final")]).toEqual([1,0,true]);
});

test("shutdown timeout reports incomplete transcription", async () => {
  vi.useFakeTimers(); const b=new FakeBrowser(); const s=new LiveSpeechSource({platform:b.platform}); const c=collect(await s.start(request));
  b.recognition.results([{transcript:"hello"}]); b.recognition.onStop=undefined; const stop=s.stop();
  await vi.advanceTimersByTimeAsync(3100); await stop;
  const error=await c.done.then(()=>undefined,e=>e);
  expect(error?.message).toMatch(/incomplete|timed out/i);
  expect(c.events.at(-1)).toMatchObject({kind:"volatile",words:[]});
});

test("pause withdraws interim words from real tracker before resume", async () => {
  const b=new FakeBrowser(); const s=new LiveSpeechSource({platform:b.platform});
  const tracker=ScriptTrackers.make(new ScriptDocument("hello there again","en"),"verbatim");
  const ingest=(e:TranscriptEvent)=>{if(e.kind!=="ended")tracker.ingest(e);};
  let c=collect(await s.start(request),ingest); b.recognition.results([{transcript:"hello there again"}]); await s.stop(); await c.done;
  const paused=tracker.snapshot.liveCursor;
  c=collect(await s.start(request),ingest); b.recognition.results([{transcript:"hello",isFinal:true,confidence:.95}]); await s.stop(); await c.done;
  expect([paused,tracker.snapshot.liveCursor]).toEqual([0,1]);
});

test("stop and unsolicited abort never restart recognition", async () => {
  const b=new FakeBrowser(); const s=new LiveSpeechSource({platform:b.platform}); const c=collect(await s.start(request));
  b.recognition.onStop=()=>{b.recognition.error("phrases-not-supported"); b.recognitions[0]?.end();};
  vi.useFakeTimers(); const stopping=s.stop(); await vi.advanceTimersByTimeAsync(3100); await stopping; await c.done.catch(()=>{});
  const b2=new FakeBrowser(); const s2=new LiveSpeechSource({platform:b2.platform}); const c2=collect(await s2.start(request));
  b2.recognition.error("aborted"); b2.recognitions[0]?.end(); await s2.stop(); await c2.done.catch(()=>{});
  expect([b.recognitions.length,b2.recognitions.length]).toEqual([1,1]);
});

test("file fails explicitly on lost recognition continuity", async () => {
  const b=new FakeBrowser(); const s=new FileSpeechSource(file,{platform:b.platform}); const c=collect(await s.start(request));
  b.contexts[0]!.currentTime=1; b.recognition.error("phrases-not-supported"); await flush();
  const retries=b.recognitions.length; if(retries>1) await s.stop();
  const error=await c.done.then(()=>undefined,e=>e);
  expect([retries,error?.message]).toEqual([1,expect.stringMatching(/continuity|interrupted/i)]);
});

test("segment times prevent a delayed result crossing a tracker tap", async () => {
  const b=new FakeBrowser(); const s=new LiveSpeechSource({platform:b.platform});
  const tracker=ScriptTrackers.make(new ScriptDocument("red green blue yellow orange purple","en"),"verbatim");
  const c=collect(await s.start(request),e=>tracker.ingest(e)); tracker.reposition(3,5); b.now=6;
  b.recognition.results([Object.assign({transcript:"red green blue",isFinal:true,confidence:.95,speechEndTime:4},{speechStartTime:1})]);
  await s.stop(); await c.done;
  expect(tracker.snapshot.committedStatuses.map(x=>x.kind)).toEqual(Array(6).fill("pending"));
  expect(c.events.find(e=>e.kind==="final")).toMatchObject({words:[{start:1,end:2},{start:2,end:3},{start:3,end:4}]});
});

test("unsupported AAC preserves transcription and reports unavailable", async () => {
  const b=new FakeBrowser({recordableTypes:["audio/webm"]}); const warnings:unknown[]=[];
  const s=new LiveSpeechSource({platform:b.platform,onRecordingUnavailable:e=>warnings.push(e)});
  const c=collect(await s.start({...request,recording:{write:async()=>{throw Error("unexpected");}}}));
  b.recognition.results([{transcript:"hello",isFinal:true}]); await s.stop(); await c.done;
  expect([warnings.length,b.recorders.length,c.events.some(e=>e.kind==="final")]).toEqual([1,0,true]);
});

test("asynchronous AAC failure reports promptly and preserves speech", async () => {
  const b=new FakeBrowser(); const warnings:unknown[]=[]; let writes=0;
  const s=new LiveSpeechSource({platform:b.platform,onRecordingUnavailable:e=>warnings.push(e)});
  const c=collect(await s.start({...request,recording:{write:async()=>{writes++;}}}));
  b.recorders[0]!.fail("encoder initialization failed"); const promptly=warnings.length;
  b.recognition.results([{transcript:"hello",isFinal:true}]); await s.stop(); const error=await c.done.then(()=>undefined,e=>e);
  expect([promptly,writes,error,c.events.some(e=>e.kind==="final")]).toEqual([1,0,undefined,true]);
});

test("suspended file activation times out without starting recognition", async () => {
  vi.useFakeTimers(); const b=new FakeBrowser(); const c=new FakeAudioContext(b); c.resume=()=>new Promise(()=>{});
  const s=new FileSpeechSource(file,{platform:{...b.platform,makeAudioContext:()=>c}});
  const start=s.start(request); const outcome=start.then(()=>undefined,e=>e); await vi.advanceTimersByTimeAsync(5000);
  const error=await outcome; if(!error) await s.stop();
  expect([error?.reason?.kind,b.recognitions.length,c.closed]).toEqual(["audioEngine",0,true]);
});

test("suspended context zeros stale meter", async () => {
  vi.useFakeTimers(); const b=new FakeBrowser(); const s=new LiveSpeechSource({platform:b.platform}); const c=collect(await s.start(request));
  const ctx=b.contexts[0]!; Object.assign(ctx,{state:"running"}); ctx.analyser.amplitude=.1; await vi.advanceTimersByTimeAsync(100);
  Object.assign(ctx,{state:"suspended"}); await vi.advanceTimersByTimeAsync(100); await s.stop(); await c.done;
  const levels=c.events.filter(e=>e.kind==="audioLevel"); expect(levels[0]?.level).toBeCloseTo(.6); expect(levels[1]?.level).toBe(0);
});

test("available alone cannot authorize file track recognition", () => {
  const b=new FakeBrowser(); vi.stubGlobal("SpeechRecognition",b.platform.recognition);
  try { expect(browserSpeechPlatform().supportsAudioTrack).toBe(false); } finally { vi.unstubAllGlobals(); }
});

test("generated track stops after natural file completion", async () => {
  const b=new FakeBrowser(); const s=new FileSpeechSource(file,{platform:b.platform}); const c=collect(await s.start(request));
  const ctx=b.contexts[0]!; ctx.sources[0]!.onended?.(); await c.done; expect(ctx.destinationStream.track.stopped).toBe(true);
});

test("range does not expire during pending play or buffering", async () => {
  vi.useFakeTimers(); const b=new FakeBrowser(); const p=await TakePlayer.load(file,b.platform); const e=b.elements[0]!;
  const gate=deferred<void>(); e.play=()=>gate.promise; p.play(0,.1); await vi.advanceTimersByTimeAsync(150);
  const pending=p.isPlaying; gate.resolve(); await flush(); await vi.advanceTimersByTimeAsync(150); const buffering=p.isPlaying;
  e.currentTime=.1; await vi.advanceTimersByTimeAsync(50); const ended=p.isPlaying; p.close(); expect([pending,buffering,ended]).toEqual([true,true,false]);
});

test("canonical phrases deduplicate", () => {
  expect(ContextualStrings.from(new ScriptDocument("We met Émilie and Émilie. Then Jennifer and JENNIFER.","en"))).toEqual(["Émilie","Jennifer"]);
});

test("downloadable is unknown until install is attempted", async () => {
  const b=new FakeBrowser({onDevice:{"en-GB":"downloadable"}}); b.installResult=false;
  expect(await SpeechModels.status(request,b.platform)).toBe("notYetChecked");
  await SpeechModels.install(request,()=>{},b.platform).catch(()=>{});
  expect(await SpeechModels.status(request,b.platform)).toBe("notInstalled");
});

test("cancelled permission start settles promptly and a late grant cannot affect the next run", async () => {
  const b = new FakeBrowser();
  const permission = deferred<FakeStream>();
  let calls = 0;
  const getUserMedia = b.platform.getUserMedia;
  if (!getUserMedia) throw new Error("Missing fake microphone.");
  const source = new LiveSpeechSource({ platform: {
    ...b.platform,
    getUserMedia: () => ++calls === 1 ? permission.promise : getUserMedia({ audio: {} }),
  } });
  let rejected = false;
  const pending = source.start(request).catch(() => { rejected = true; });
  await flush();
  expect(calls).toBe(1);
  await source.stop();
  await flush();
  const promptly = rejected;
  const current = collect(await source.start(request));
  const oldTrack = new FakeStream();
  permission.resolve(oldTrack);
  await pending;
  await flush();
  expect(oldTrack.track.stopped).toBe(true);
  expect(b.streams[0]?.track.stopped).toBe(false);
  await source.stop();
  await current.done;
  expect(promptly).toBe(true);
});

test("stop freezes time and restart guard synchronously", async () => {
  const b = new FakeBrowser();
  const source = new LiveSpeechSource({ platform: b.platform });
  const collected = collect(await source.start(request));
  const old = b.recognition;
  old.onStop = undefined;
  b.now = 1;
  const stopping = source.stop();
  b.now = 3;
  old.results([{ transcript: "hello", isFinal: true, confidence: .95 }]);
  old.end();
  await stopping;
  await collected.done;
  expect(b.recognitions).toHaveLength(1);
  expect(collected.events.find(e => e.kind === "final")?.at).toBe(1);
});

test("an inactive encoder that never delivers stop cannot hold the microphone forever", async () => {
  vi.useFakeTimers();
  const b = new FakeBrowser();
  const source = new LiveSpeechSource({ platform: b.platform });
  let writes = 0;
  const collected = collect(await source.start({ ...request, recording: { write: async () => { writes++; } } }));
  const recorder = b.recorders[0]!;
  recorder.state = "inactive";
  recorder.fail("encoder failed before starting");
  let finished = false;
  const stopping = source.stop().then(() => { finished = true; });
  await vi.advanceTimersByTimeAsync(6000);
  const released = b.streams[0]?.track.stopped;
  const promptly = finished;
  recorder.onstop?.(); // Release the old implementation as well.
  await stopping;
  await collected.done;
  expect([promptly, released, writes]).toEqual([true, true, 0]);
});

test("a discarded recorder cannot report failure into a later take", async () => {
  const b = new FakeBrowser();
  const source = new LiveSpeechSource({ platform: b.platform });
  b.startError = new Error("start refused");
  await source.start({ ...request, recording: { write: async () => {} } }).catch(() => {});
  const discarded = b.recorders[0]!;
  b.startError = undefined;
  let writes = 0;
  const collected = collect(await source.start({ ...request, recording: { write: async () => { writes++; } } }));
  discarded.fail("late failure");
  await source.stop();
  await collected.done;
  expect([source.recordingError, writes]).toEqual([undefined, 1]);
});
