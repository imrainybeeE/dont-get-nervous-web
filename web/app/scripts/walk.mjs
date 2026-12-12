import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { selectTarget, withTarget, targetURL, preparePage, requireWorkspace, gpuArgs } from "./capture.mjs";
const { chromium, webkit } = createRequire(new URL("../../package.json", import.meta.url))("playwright");
// --only <text,text> runs just the items whose number and label contain one of them.
const { values, positionals } = parseArgs({ allowPositionals: true, options: { target: { type: "string" }, only: { type: "string" } } });
const target = selectTarget(values.target);
const engine = positionals[0] || "chromium";
if (positionals.length > 1 || !["chromium", "webkit"].includes(engine)) throw new Error("Expected chromium|webkit [--target app|prototype]");
try {
await withTarget(target, async base => {
const b = await ({ chromium, webkit })[engine].launch(engine === "chromium" ? { args: gpuArgs } : {});
try {
  // A missing workspace is a single clear prerequisite failure, not dozens of timeouts.
  if (target === "app") {
    const preflight = await b.newPage(), errors = [];
    preflight.on("pageerror", e => errors.push(e.message));
    preflight.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    try {
      await preparePage(preflight, target);
      await preflight.goto(targetURL(base, target, "scheme=light"));
      await requireWorkspace(preflight, target);
    } finally { await preflight.close(); }
    if (errors.length) throw new Error("app preflight browser errors: " + JSON.stringify(errors));
  }
let fails = 0, passes = 0, skips = 0, probeErrors = 0;
const ok = (cond, msg) => { if (!cond) { fails++; console.log("  FAIL", msg); } else { passes++; console.log("  ok  ", msg); } };
const wait = (p, ms) => p.waitForTimeout(ms);
// Minimum settling window plus consecutive stable geometry samples.
const settle = async p => {
  await wait(p,800);
  await p.evaluate(async()=>{
    const snapshot=()=>["#slab","#col","#toolbar","#sidebar","#coach"].map(sel=>{
      const r=document.querySelector(sel).getBoundingClientRect();
      return [r.x,r.y,r.width,r.height].map(n=>Math.round(n*4)/4).join(",");
    }).join("|");
    let previous=snapshot(),stable=0;
    const deadline=performance.now()+1600;
    while(stable<3 && performance.now()<deadline){
      await new Promise(r=>setTimeout(r,50));
      const next=snapshot(); stable=next===previous?stable+1:0; previous=next;
    }
    if(stable<3) throw Error("layout did not settle: "+previous);
  });
};
async function page(vp, opts = {}) {
  const p = await b.newPage({ viewport: vp, hasTouch: !!opts.touch, isMobile: false, reducedMotion: opts.reducedMotion || "no-preference" });
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  p.once("close", () => ok(!errors.length, "console: " + vp.width + "x" + vp.height + (errors.length ? " " + JSON.stringify(errors) : " zero errors")));
  await preparePage(p, target);
  await p.addInitScript(() => {
    window.walkRAF = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(time => { window.walkRAF++; callback(time); });
  });
  try {
    const response=await p.goto(targetURL(base, target, opts.q || "?scheme=light"), { waitUntil:"load",timeout:60000 });
    if(!response?.ok()) throw Error(target+" navigation failed: "+response?.status());
    await requireWorkspace(p, target);
    await p.evaluate(()=>document.fonts.ready.then(()=>true));
    await settle(p);
    return p;
  } catch(error) { await p.close(); throw error; }
}
const attr = (p, sel, a) => p.$eval(sel, (e, a) => e.getAttribute(a), a);
const inert = (p, sel) => p.$eval(sel, (e) => e.inert);
try {

const laptop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const smallPhone = { width: 320, height: 640 };
const mini = { width: 744, height: 1133 };
const shortcut = process.platform === "darwin" ? "Meta" : "Control";
const expanded = (p, id) => attr(p, "#toggle-" + id, "aria-expanded");
const currentFocus = p => p.evaluate(() => document.activeElement.id || document.activeElement.tagName);
const scriptIdentity = p => p.locator("#col").evaluate(e=>JSON.stringify([...e.querySelectorAll("h3,p")].map(n=>n.textContent.trim())));
const surface = (p, sel) => p.$eval(sel, e => {
  const s = getComputedStyle(e), r = e.getBoundingClientRect();
  return { hidden: e.hidden, display: s.display, visibility: s.visibility, opacity: +s.opacity, width: r.width, height: r.height };
});
const closedSurface = async (p,sel) => { const s=await surface(p,sel); return s.hidden||s.display==="none"||s.visibility==="hidden"; };
const shown = s => !s.hidden && s.display !== "none" && s.visibility === "visible" && s.opacity > .95 && s.width > 0 && s.height > 0;
const check = (item, label, condition, observed) => ok(condition, item + ": " + label + (condition ? "" : "; observed " + JSON.stringify(observed)));
const skip = (item, reason) => { skips++; console.log("  SKIP " + item + ": " + reason); };
// Each independent scenario owns a fresh page, so a real failure cannot poison later checks.
async function probe(item, label, vp, opts, fn) {
  if (values.only && !values.only.split(",").some(part => ("item " + item + " " + label).includes(part))) return;
  console.log("== " + engine + " item " + item + " " + label);
  let p;
  try {
    p = await page(vp, opts);
    await fn(p);
  } catch (e) {
    probeErrors++;
    check(item, label + " (probe error, dependent assertions unverified)", false, String(e.message));
    if (p) {
      console.log("  state:", await p.evaluate(() => ({
        mode: document.querySelector("#app")?.dataset.mode,
        active: document.activeElement?.outerHTML.slice(0, 250),
        expanded: [...document.querySelectorAll("#toolbar [aria-expanded]")].map(e => [e.id, e.getAttribute("aria-expanded")])
      })).catch(() => null));
    }
  } finally { if (p) await p.close(); }
}
const menuVisible = p => surface(p, "#more-menu");
const openMenu = async p => { await p.locator("#more").click(); await settle(p); };
// The More menu's items are real screens now; the demo hook raises a plain toast.
const triggerToast = p => p.evaluate(() => window.lookDemo.toast("Walk toast"));

async function legacy(label,vp,opts,fn){ await probe("legacy",label,vp,opts,fn); }
const modeOf=p=>attr(p,"#app","data-mode");
const running=async p=>await modeOf(p)==="rehearse";
const panels=async p=>[await expanded(p,"sidebar"),await expanded(p,"coach")].join();
async function layout(p,name){await p.evaluate(n=>window.lookDemo.layout(n),name);await settle(p);}
const lc=(label,cond,observed)=>check("legacy",label,cond,observed);
await legacy("laptop panels",laptop,{},async p=>{
  await p.click("#toggle-sidebar");await settle(p);
  lc("sidebar closes by button",await expanded(p,"sidebar")==="false"&&await inert(p,"#sidebar"),await panels(p));
  await layout(p,"coach");await p.keyboard.press(shortcut+"+Backslash");await settle(p);
  lc("sidebar reopens by shortcut",await expanded(p,"sidebar")==="true",await panels(p));
  await layout(p,"main");await p.keyboard.press(shortcut+"+KeyJ");await settle(p);
  lc("coach closes by shortcut",await expanded(p,"coach")==="false"&&await inert(p,"#coach"),await panels(p));
  await layout(p,"side");await p.click("#toggle-coach");await settle(p);
  lc("coach reopens by button",await expanded(p,"coach")==="true",await panels(p));
  await layout(p,"main");
  const closing=await p.evaluate(async()=>{const e=document.querySelector("#toggle-sidebar");e.click();const closing=e.getAttribute("aria-expanded");await new Promise(r=>setTimeout(r,150));e.click();return closing;});
  await settle(p);const side=await p.$eval("#app",e=>parseFloat(e.style.getPropertyValue("--side")));
  lc("mid-flight reversal settles open",closing==="false"&&await expanded(p,"sidebar")==="true"&&Math.abs(side-1)<.002,{closing,side});
});
await legacy("laptop rehearsal",laptop,{},async p=>{
  await p.click("#rehearse");await settle(p);const started=await running(p);
  lc("rehearse starts by button",started,await modeOf(p));
  let miss=false;if(started)try{await p.waitForFunction(()=>!!document.querySelector("#col .w.miss"),null,{timeout:7000});miss=true;}catch{}
  lc("a miss shows during rehearsal",miss,await modeOf(p));
  await p.keyboard.press("Escape");await settle(p);
  lc("Escape stops rehearsal and restores layout",started&&!(await running(p))&&await panels(p)==="true,true",await panels(p));
});
await legacy("R shortcut",laptop,{},async p=>{
  await p.keyboard.press("r");await settle(p);const started=await running(p);
  await p.keyboard.press("r");await settle(p);
  lc("R starts and stops rehearsal",started&&!(await running(p)),{started,mode:await modeOf(p)});
});
await legacy("Blackout button and Escape",laptop,{},async p=>{
  await p.click("#blackout");await settle(p);const opened=await p.locator(".bo-scene").count()===1&&await inert(p,"#app");
  lc("Blackout opens, workspace inert",opened,{opened});
  await p.keyboard.press("Escape");await wait(p,1400);
  lc("Escape leaves Blackout",opened&&await p.locator(".bo-scene").count()===0&&!(await inert(p,"#app")),{scene:await p.locator(".bo-scene").count(),inert:await inert(p,"#app")});
});
await legacy("Blackout keyboard and click",laptop,{},async p=>{
  await p.keyboard.press("b");await settle(p);const opened=await p.locator(".bo-scene").count()===1;
  if(opened){const exit=p.locator(".bo-exit");if(await exit.count()){await p.mouse.click(700,450);await exit.click();}else await p.mouse.click(700,450);}
  await wait(p,1400);
  lc("B opens and a click leaves Blackout",opened&&await p.locator(".bo-scene").count()===0&&!(await inert(p,"#app")),{opened,scene:await p.locator(".bo-scene").count()});
});
await legacy("More navigation",laptop,{},async p=>{
  await openMenu(p);lc("More opens",shown(await menuVisible(p)),await menuVisible(p));
  const names=(await p.locator("#more-menu [role=menuitem]").allTextContents()).map(x=>x.trim());
  // A press-opened menu holds focus itself (no ring on an item, as on macOS): the first Down lands on the first item.
  const focused=()=>p.evaluate(()=>document.activeElement.getAttribute("role")==="menu"?"(menu)":document.activeElement.textContent.trim());
  const before=await focused();
  await p.keyboard.press("ArrowDown");const after=await focused();
  await p.keyboard.press("ArrowDown");const second=await focused();
  const ok=before==="(menu)"?after===names[0]&&second===names[1]:names.includes(before)&&after===names[(names.indexOf(before)+1)%names.length];
  lc("arrow keys move in the menu",names.length>1&&ok,{before,after,second,names});
  await p.keyboard.press("Escape");await settle(p);
  lc("Escape closes More, focus back",await closedSurface(p,"#more-menu")&&await currentFocus(p)==="more",{surface:await menuVisible(p),focus:await currentFocus(p)});
});
await legacy("More outside click",laptop,{},async p=>{
  await openMenu(p);const opened=shown(await menuVisible(p));await p.mouse.click(700,600);await settle(p);
  lc("outside click closes More",opened&&await closedSurface(p,"#more-menu"),await menuVisible(p));
});
for(const how of ["hover","keyboard"])await legacy("logo "+how,laptop,{},async p=>{
  const value=()=>p.$eval("#sb-top",e=>Number(e.style.getPropertyValue("--logo")));
  // The workspace tells keyboard from pointer by the last input, so a key goes first; Enter would go Home (wire/keys.mjs).
  if(how==="hover")await p.hover("#logo");else{await p.keyboard.press("Shift");await p.focus("#logo");}
  await settle(p);const opened=await value()>.95;
  lc("logo opens "+how,opened,await value());
  if(how==="hover")await p.mouse.move(700,600);else await p.keyboard.press("Escape");
  await settle(p);lc("logo closes "+how,opened&&await value()<.05,await value());
});
await legacy("account menu",laptop,{},async p=>{
  await p.click("#account");await settle(p);const opened=shown(await surface(p,"#account-menu"));
  lc("account menu opens",opened,await surface(p,"#account-menu"));
  if(target==="app") {
    const fill=await p.$eval("#account-menu",element=>getComputedStyle(element).backgroundColor);
    const alpha=Number(fill.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/)?.[1]);
    lc("account menu keeps a dense but translucent tint",alpha>=.92&&alpha<.95,fill);
  }
  await p.keyboard.press("Escape");await settle(p);
  lc("account menu closes",opened&&await closedSurface(p,"#account-menu"),await surface(p,"#account-menu"));
});
await legacy("document switching",laptop,{},async p=>{
  await p.locator("#tabs").getByRole("button",{name:"Q&A answers",exact:true}).click();await settle(p);
  const t=await p.locator("#col").textContent();lc("a doc tab switches the script",t.includes("How does it follow"),t);
});
await legacy("Add tab commit",laptop,{},async p=>{
  const tabs=p.locator("#tabs .tab"),n=await tabs.count();await p.click("#add-tab");await settle(p);
  await p.keyboard.type("Closing");await p.keyboard.press("Enter");await settle(p);const names=await tabs.allTextContents();
  lc("Add tab names a new tab",names.length===n+1&&names.includes("Closing")&&await p.locator("#tabs input").count()===0,names);
});
await legacy("Add tab cancellation",laptop,{},async p=>{
  const tabs=p.locator("#tabs .tab"),names=await tabs.allTextContents();await p.click("#add-tab");await settle(p);
  const created=await tabs.count()===names.length+1;await p.keyboard.press("Escape");await settle(p);
  const after=await tabs.allTextContents();lc("Escape undoes Add tab",created&&JSON.stringify(names)===JSON.stringify(after)&&await p.locator("#tabs input").count()===0,{names,after,created});
});
await legacy("coach message",laptop,{},async p=>{
  const n=await p.locator("#thread .said-coach").count();await p.locator("#composer input").fill("How do I slow down?");await p.keyboard.press("Enter");
  // A fresh profile has the free AI off, so the coach answers with a reply, a plain error, or its offer to turn the AI on.
  try{await p.waitForFunction(n=>document.querySelectorAll("#thread .said-coach").length>n||!!document.querySelector("#thread .coach-error[role=alert], #thread .coach-offer"),n,{timeout:4000});}catch{}
  const after=await p.locator("#thread .said-coach").count(),error=await p.locator("#thread .coach-error[role=alert], #thread .coach-offer").textContent().catch(()=>null);
  lc("coach answers a message",(after===n+1||!!error)&&await p.locator("#thread .said-me").last().textContent()==="How do I slow down?",{n,after,error});
});
for(const [name,vp] of [["iPad landscape",{width:1180,height:820}],["iPad portrait",{width:820,height:1180}]]){
  await legacy(name+" initial and coach",vp,{touch:true},async p=>{
    lc("starts with sidebar, coach closed",await panels(p)==="true,false",await panels(p));
    await p.tap("#toggle-coach");await settle(p);lc("opening coach closes sidebar",await panels(p)==="false,true",await panels(p));
  });
  await legacy(name+" sidebar and toolbar",vp,{touch:true},async p=>{
    await layout(p,"coach");await p.tap("#toggle-sidebar");await settle(p);lc("opening sidebar closes coach",await panels(p)==="true,false",await panels(p));
    const r=await p.locator("#toolbar").boundingBox();lc("toolbar fully on screen",r&&r.x>=-.5&&r.x+r.width<=vp.width+.5,r);
  });
  await legacy(name+" rehearsal",vp,{touch:true},async p=>{
    await p.tap("#rehearse");await settle(p);const started=await running(p);if(started){await p.tap("#rehearse");await settle(p);}
    lc("tap starts and stops rehearsal",started&&!(await running(p)),{started,mode:await modeOf(p)});
  });
}
await legacy("phone sidebar",phone,{touch:true},async p=>{
  lc("starts on the script",await panels(p)==="false,false",await panels(p));
  await p.tap("#toggle-sidebar");await settle(p);const opened=await expanded(p,"sidebar")==="true"&&shown(await surface(p,"#close-sidebar"));
  lc("sidebar open shows a way back",opened,await surface(p,"#close-sidebar"));
  if(opened){await p.tap("#close-sidebar");await settle(p);}
  lc("sidebar closes by its button",opened&&await expanded(p,"sidebar")==="false",await panels(p));
});
await legacy("phone tab selection",phone,{touch:true},async p=>{
  await layout(p,"side");await p.locator("#tabs").getByRole("button",{name:"Opening hook",exact:true}).tap();await settle(p);
  const t=await p.locator("#col").textContent();lc("picking a tab returns to its script",await expanded(p,"sidebar")==="false"&&t.includes("Raise your hand"),{t,panels:await panels(p)});
});
await legacy("phone coach",phone,{touch:true},async p=>{
  await p.tap("#toggle-coach");await settle(p);const opened=await expanded(p,"coach")==="true"&&shown(await surface(p,"#close-coach"));
  lc("coach open shows a way back",opened,await surface(p,"#close-coach"));
  if(opened){await p.tap("#close-coach");await settle(p);}
  lc("coach closes by its button",opened&&await expanded(p,"coach")==="false",await panels(p));
});
await legacy("phone slab edge",phone,{touch:true},async p=>{
  await layout(p,"coach");await p.touchscreen.tap(20,500);await settle(p);
  lc("tapping the slab edge closes the coach",await expanded(p,"coach")==="false",await panels(p));
});
await legacy("phone toolbar and listening",phone,{touch:true},async p=>{
  const r=await p.locator("#toolbar").boundingBox();lc("toolbar fully on screen",r&&r.x>=-.5&&r.x+r.width<=phone.width+.5,r);
  await p.tap("#rehearse");await settle(p);const s=await surface(p,"#listening"),a=await p.locator("#listening").boundingBox(),b=await p.locator("#rehearse").boundingBox();
  const overlap=a&&b&&a.x+a.width>b.x&&a.x<b.x+b.width&&a.y+a.height>b.y&&a.y<b.y+b.height;
  lc("listening strip clear of Stop",await running(p)&&shown(s)&&a&&b&&!overlap,{a,b,s});
  if(await running(p)){await p.tap("#rehearse");await settle(p);}
});

await probe(1, "More interrupted exit", laptop, {}, async p => {
  await openMenu(p);
  const initial = await menuVisible(p);
  const timing = await p.evaluate(() => {
    const more=document.querySelector("#more"), menu=document.querySelector("#more-menu");
    const t=performance.now();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
    const closed=more.getAttribute("aria-expanded")==="false";
    // Activate the real control, using the keyboard path even if press handling changed.
    more.focus({preventScroll:true}); more.click();
    return {ms:performance.now()-t,closed,reopened:more.getAttribute("aria-expanded")==="true",hidden:menu.hidden};
  });
  await wait(p,800);
  const s=await menuVisible(p);
  check(1,"More survives immediate reopen",shown(initial)&&timing.ms<=50&&timing.closed&&timing.reopened&&shown(s),{initial,timing,final:s});
});
await probe(1, "toast interrupted exit", laptop, {}, async p => {
  await triggerToast(p);
  await wait(p,800);
  const initial=await surface(p,"#toast");
  // Observe the actual exit animation, not a guess about its delay or frame scheduling.
  const timing = await p.evaluate(() => new Promise(resolve => {
    const toast = document.querySelector("#toast"), started = performance.now();
    function sample() {
      const exiting = toast.getAnimations().some(a => {
        const f = a.effect?.getKeyframes() || [];
        return a.playState === "running" && Number(f.at(-1)?.opacity) === 0;
      });
      if (exiting || toast.hidden || getComputedStyle(toast).display==="none") {
        const t = performance.now();
        window.lookDemo.toast("Walk toast replaced");
        resolve({ delay: performance.now() - t, sawExit: exiting, elapsed: t - started });
      } else if (performance.now() - started > 5000) resolve(null);
      else requestAnimationFrame(sample);
    }
    sample();
  }));
  await settle(p);
  const s = await surface(p, "#toast");
  const content = await p.locator("#toast").textContent();
  check(1, "toast survives immediate replacement", shown(initial) && timing && timing.delay <= 50 && shown(s) && /Walk toast replaced/.test(content), { initial,timing, content, ...s });
});
await probe(1,"listening strip interrupted exit",laptop,{},async p=>{
  await p.locator("#rehearse").click(); await settle(p);
  const initial=await surface(p,"#listening"), started=await running(p);
  const timing=await p.evaluate(()=>{
    const app=document.querySelector("#app"),t=performance.now();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
    const stopped=app.dataset.mode!=="rehearse";
    document.querySelector("#rehearse").click();
    // A real take opens its session asynchronously; the restart must land within a few frames.
    return new Promise(done=>{const look=()=>app.dataset.mode==="rehearse"||performance.now()-t>120?done({ms:performance.now()-t,stopped,restarted:app.dataset.mode==="rehearse"}):requestAnimationFrame(look);look();});
  });
  await wait(p,800);
  const s=await surface(p,"#listening"), mode=await modeOf(p);
  check(1,"listening survives immediate restart",started&&shown(initial)&&timing.ms<=120&&timing.stopped&&timing.restarted&&mode==="rehearse"&&shown(s),{initial,timing,mode,final:s});
});
const readGeometry=()=>{
  const s=document.querySelector("#script"),slab=document.querySelector("#slab").getBoundingClientRect();
  const paragraphs=[...document.querySelectorAll("#col p")];
  const top=Math.max(0,s.getBoundingClientRect().top)+26, bottom=Math.min(innerHeight,s.getBoundingClientRect().bottom)-140;
  let right=-Infinity,first=-1;
  for(const [i,e] of paragraphs.entries()){
    const range=document.createRange();range.selectNodeContents(e);
    for(const r of range.getClientRects()){
      // Range returns text rects even when an overflow ancestor clips them.
      if(r.width&&r.height&&r.bottom>top&&r.top<bottom){
        if(first<0)first=i;
        right=Math.max(right,r.right);
      }
    }
  }
  return {scroll:s.scrollWidth,client:s.clientWidth,right:Number.isFinite(right)?right:null,edge:slab.right-20,first,scrollTop:s.scrollTop,slabWidth:slab.width,coach:document.querySelector("#toggle-coach").getAttribute("aria-expanded")};
};
for(const direction of ["open","close"])await probe(2,"live text reflow "+direction,laptop,{q:"?scheme=light&layout="+(direction==="open"?"side":"main")},async p=>{
  // The stock script fits on a wide slab. Extend it in this isolated page so
  // reading-position preservation is tested far from either scroll boundary.
  const setup=await p.evaluate(()=>{
    const col=document.querySelector("#col"),s=document.querySelector("#script"),original=[...col.querySelectorAll("p")];
    for(let n=0;n<5;n++)for(const para of original){
      const copy=para.cloneNode(true);copy.prepend("Section "+(n+2)+". ");col.append(copy);
    }
    const para=col.querySelectorAll("p")[8];
    const range=document.createRange();range.selectNodeContents(para);
    const first=range.getClientRects()[0];
    s.scrollTop+=first.top-s.getBoundingClientRect().top-45;
    return {target:8,max:s.scrollHeight-s.clientHeight};
  });
  await settle(p);
  const before=await p.evaluate(readGeometry);
  const samples=await p.evaluate(async source=>{
    const measure=new Function("return ("+source+")")();
    const start=performance.now(),out=[];
    document.querySelector("#toggle-coach").click();
    // Sample at least every 50 ms, with a final observation after settling.
    do{
      out.push({ms:performance.now()-start,...measure()});
      await new Promise(r=>setTimeout(r,50));
    }while(performance.now()-start<900);
    return out;
  },readGeometry.toString());
  await settle(p);
  const after=await p.evaluate(readGeometry);
  samples.push({...after,ms:samples.at(-1).ms+950});
  const intermediate=samples.slice(0,-1).filter(x=>Math.abs(x.slabWidth-before.slabWidth)>1&&Math.abs(x.slabWidth-after.slabWidth)>1);
  const moved=before.coach!==(direction==="open"?"true":"false")&&after.coach===(direction==="open"?"true":"false")&&Math.abs(before.slabWidth-after.slabWidth)>50;
  const bad=samples.filter(x=>x.scroll>x.client+1||x.right===null||x.right>x.edge+.5);
  const worst=bad.sort((a,b)=>Math.max(b.scroll-b.client,b.right-b.edge)-Math.max(a.scroll-a.client,a.right-a.edge))[0];
  check(2,direction+" has no horizontal overflow or clipped text",moved&&intermediate.length>0&&samples.length>=10&&!bad.length,{before,after,worst,samples:samples.length,intermediate:intermediate.length});
  check(2,direction+" preserves first visible paragraph",moved&&before.first===setup.target&&before.scrollTop>0&&before.scrollTop<setup.max-20&&after.first===before.first,{setup,before,after});
});
const focusState=p=>p.evaluate(()=>{
  const e=document.activeElement,r=e.getBoundingClientRect();
  let visible=true;
  for(let n=e;n;n=n.parentElement){
    const s=getComputedStyle(n);
    if(n.inert||n.hidden||n.getAttribute("aria-hidden")==="true"||s.display==="none"||s.visibility!=="visible"||+s.opacity<=.01)visible=false;
  }
  const x=Math.max(0,r.left),y=Math.max(0,r.top),right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);
  const onScreen=right>x&&bottom>y;
  // Identify elements uniquely even if several unnamed buttons share text.
  const identity=[...document.querySelectorAll("*")].indexOf(e);
  return {identity,id:e.id||e.tagName,toolbar:!!e.closest("#toolbar"),visible,onScreen,rect:[r.x,r.y,r.width,r.height],body:e===document.body};
});
async function walkFocus(p,key="Tab"){
  const states=[],seen=new Set();
  const start=await focusState(p);
  const limit=await p.evaluate(()=>document.querySelectorAll("button,a[href],input,select,textarea,[tabindex],[contenteditable]").length+12);
  let complete=false;
  for(let i=0;i<limit*2;i++){
    await p.keyboard.press(key);const state=await focusState(p);states.push(state);
    if(seen.has(state.identity)){complete=states.some(s=>!s.body)&&!start.body;break;}
    seen.add(state.identity);
  }
  return {states,complete};
}
async function focusTraversal(p,anchor){
  const results=[];
  const keys=engine==="webkit"&&process.platform==="darwin"?["Tab","Alt+Tab","Shift+Alt+Tab"]:["Tab","Shift+Tab"];
  for(const key of keys){
    await p.locator(anchor).focus();results.push(await walkFocus(p,key));
  }
  // WebKit's plain Tab skips buttons (Safari's default); Option+Tab is its full keyboard order.
  return {states:results.flatMap(r=>r.states),complete:results.every((r,i)=>r.complete||(engine==="webkit"&&keys[i]==="Tab"))};
}
await probe(4,"rehearsal focus",laptop,{},async p=>{
  await p.locator("#rehearse").click();await settle(p);
  const traversal=await focusTraversal(p,"#rehearse");
  const bad=traversal.states.filter(s=>!s.body&&(!s.visible||!s.onScreen));
  check(4,"rehearsal Tab avoids hidden and off-screen elements",await running(p)&&traversal.complete&&!bad.length,{complete:traversal.complete,bad,visited:traversal.states.length});
});
await probe(4,"phone sidebar focus",phone,{touch:true},async p=>{
  await p.tap("#toggle-sidebar");await settle(p);
  const traversal=await focusTraversal(p,"#account");
  const direct=await p.evaluate(()=>[...document.querySelectorAll("#toolbar button")].map(e=>{
    e.focus({preventScroll:true});return {id:e.id,focused:document.activeElement===e,tabIndex:e.tabIndex};
  }));
  const bad=traversal.states.filter(s=>s.toolbar);
  check(4,"open phone sidebar excludes toolbar from focus",await expanded(p,"sidebar")==="true"&&traversal.complete&&!bad.length&&!direct.some(s=>s.focused),{complete:traversal.complete,bad,direct});
});
for (const [name,key] of [["coach","KeyJ"],["sidebar","Backslash"]]) await probe(4,"panel shortcut focus "+name,laptop,{q:"?scheme=light&layout=sheet"},async p=>{
    await p.locator("#toggle-" + name).focus();
    await p.keyboard.press(shortcut + "+" + key); await settle(p);
    const opened = await p.evaluate(name => ({ inside: document.querySelector("#" + name).contains(document.activeElement), active: document.activeElement.id || document.activeElement.tagName }), name);
    check(4, name + " shortcut focuses panel", await expanded(p,name) === "true" && opened.inside, opened);
    // Exercise restoration from inside even if the opening focus transfer failed.
    if(await expanded(p,name)!=="true")await layout(p,name==="coach"?"coach":"side");
    if (!opened.inside) await p.locator(name === "coach" ? "#composer input" : "#account").focus();
    await p.keyboard.press(shortcut + "+" + key); await settle(p);
    const closed = await currentFocus(p);
    check(4, name + " shortcut restores opener focus", await expanded(p,name) === "false" && closed === "toggle-" + name, { closed, expanded: await expanded(p,name) });
});
for (const action of ["Escape","Tab","Shift+Tab","outside click"]) await probe(4,"menu dismissal "+action,laptop,{},async p=>{
    await openMenu(p);
    const opened=shown(await menuVisible(p));
    if (action === "outside click") await p.mouse.click(700,600);
    else await p.keyboard.press(action);
    await settle(p);
    const s = await menuVisible(p), active = await currentFocus(p);
    check(4, action + " dismisses More" + (action === "Escape" ? " and restores focus" : ""), opened && await closedSurface(p,"#more-menu") && (action !== "Escape" || active === "more"), { opened,...s, active });
});
async function renameTab(p, tab, name) {
  await tab.click(); await settle(p);
  await tab.focus(); await p.keyboard.press("F2");
  const input = tab.locator("input");
  await input.fill(name); await input.press("Enter"); await settle(p);
}
await probe(5, "duplicate display names", laptop, {}, async p => {
  const tabs = p.locator("#tabs .tab"), main = await scriptIdentity(p);
  await tabs.nth(1).click(); await settle(p);
  const opening = await scriptIdentity(p);
  await renameTab(p, tabs.nth(1), "Main pitch");
  await tabs.nth(0).click(); await settle(p); const original = await scriptIdentity(p), firstSelected=await tabs.nth(0).getAttribute("aria-current")==="page";
  await tabs.nth(1).click(); await settle(p); const renamed = await scriptIdentity(p);
  const names=(await tabs.allTextContents()).map(t=>t.trim());
  check(5,"same-named tabs keep separate scripts",firstSelected&&names[0]==="Main pitch"&&names[1]==="Main pitch"&&original===main&&renamed===opening&&main!==opening&&await tabs.nth(1).getAttribute("aria-current")==="page",{names,original,renamed,expectedOriginal:main,expectedRenamed:opening});
});
await probe(6, "phone Add tab", phone, { touch: true }, async p => {
  await p.tap("#toggle-sidebar"); await settle(p); await p.tap("#add-tab"); await settle(p);
  const state = await p.evaluate(() => {
    const input = document.querySelector("#tabs input");
    return { open: document.querySelector("#toggle-sidebar").getAttribute("aria-expanded"), focused: input === document.activeElement,
      editable: !!input && !input.disabled && !input.readOnly && !input.closest("[inert]"), input: !!input };
  });
  check(6, "Add tab keeps sidebar and focused editable name", state.open === "true" && state.focused && state.editable, state);
  if (!state.open || state.open === "false") { await p.tap("#toggle-sidebar"); await settle(p); }
  // Recover the failed path to independently test blank-script behavior.
  const input = p.locator("#tabs input");
  if (await input.count()) { await input.fill("Walk new tab"); await input.press("Enter"); await settle(p); }
  const names = await p.locator("#tabs .tab").allTextContents();
  const active=await p.locator("#tabs .tab[aria-current=page]").textContent();
  const named=names.includes("Walk new tab")&&active.trim()==="Walk new tab"&&await p.locator("#tabs input").count()===0;
  check(6,"Enter keeps the named tab",named,{names,active});
  const blank = await p.evaluate(() => ({
    text: document.querySelector("#col").textContent,
    disabled: ["rehearse","blackout"].map(id => {
      const e = document.getElementById(id); return { id, disabled: e.disabled || e.getAttribute("aria-disabled") === "true" };
    })
  }));
  check(6, "blank tab has no unsupported paste prompt", named&&!/Paste or type your script here/i.test(blank.text)&&!/Good morning|Raise your hand|How does it follow/.test(blank.text), blank.text);
  check(6, "blank tab disables rehearsal actions", named&&blank.disabled.every(e => e.disabled), blank.disabled);
  if (await expanded(p,"sidebar") === "true") { await p.tap("#close-sidebar"); await settle(p); }
  // Focus a non-editing workspace target, so a typing guard cannot hide a shortcut bug.
  await p.evaluate(()=>{document.activeElement.blur();});
  for(const key of ["r","b"]){
    await p.evaluate(()=>{
      window.walkModeEvents=[];
      new MutationObserver(records=>{
        for(const r of records){
          if(r.type==="attributes")window.walkModeEvents.push({old:r.oldValue,current:r.target.getAttribute("data-mode")});
          else for(const n of r.addedNodes)if(n.nodeType===1&&(n.matches(".bo-scene")||n.querySelector(".bo-scene")))window.walkModeEvents.push({blackout:true});
        }
      }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeOldValue:true,attributeFilter:["data-mode"]});
    });
    const before=await p.evaluate(()=>({mode:document.querySelector("#app").dataset.mode,bo:!!document.querySelector(".bo-scene"),typing:document.activeElement.matches("input,textarea,[contenteditable=true]")}));
    await p.keyboard.press(key);await wait(p,800);
    const after=await p.evaluate(()=>({mode:document.querySelector("#app").dataset.mode,bo:!!document.querySelector(".bo-scene"),events:window.walkModeEvents}));
    check(6,key.toUpperCase()+" cannot start "+(key==="r"?"rehearsal":"Blackout")+" on blank tab",named&&!before.mode&&!before.bo&&!before.typing&&!after.mode&&!after.bo&&!after.events.some(e=>e.blackout||e.old==="rehearse"||e.current==="rehearse"),{before,after});
    if(after.mode||after.bo){await p.keyboard.press("Escape");await wait(p,1400);}
  }
});

async function touchTargets(p, selectors, inside = false) {
  return p.evaluate(({ selectors, inside }) => {
    const controls = selectors.flatMap(s => [...document.querySelectorAll(s)]);
    return controls.map(e => {
      const r = e.getBoundingClientRect(), x = r.x+r.width/2, y = r.y+r.height/2;
      const hits = [[0,0],[-21,0],[21,0],[0,-21],[0,21]].map(([dx,dy]) => {
        const h = document.elementFromPoint(x+dx,y+dy);
        return { dx,dy, hit: h?.closest("button,a")?.id || h?.className?.baseVal || h?.tagName || null, ok: !!h && e.contains(h) };
      });
      return { id: e.id || e.getAttribute("aria-label"), rect: [r.x,r.y,r.width,r.height], fits: !inside || (r.left >= -0.01 && r.right <= innerWidth+.01 && r.top >= 0 && r.bottom <= innerHeight), hits };
    });
  }, { selectors, inside });
}
for (const vp of [phone, smallPhone]) await probe(7, vp.width + "px touch targets", vp, { touch: true }, async p => {
  const toolbar = await touchTargets(p, ["#toolbar button"], vp.width === 320);
  const bad = rows => rows.filter(e => !e.fits || e.hits.some(h => !h.ok));
  check(7, vp.width + "px toolbar has 44px hit targets and fits", toolbar.length>=5&&!bad(toolbar).length, {count:toolbar.length,bad:bad(toolbar)});
  // Establish each panel independently of shortcut behaviour.
  await layout(p,"side");
  const side = await touchTargets(p, ["#account","#logo","#close-sidebar"]);
  check(7, vp.width + "px sidebar touch targets", side.length===3&&!bad(side).length,{count:side.length,bad:bad(side)});
  await layout(p,"coach");
  const coach = await touchTargets(p, ["#composer button","#close-coach"]);
  check(7, vp.width + "px coach touch targets", coach.length===2&&!bad(coach).length,{count:coach.length,bad:bad(coach)});
});
await probe(9, "reduced motion", laptop, { reducedMotion: "reduce" }, async p => {
  const motion = await p.evaluate(async () => {
    const e = document.querySelector("#tabs .lens");
    const tab = [...document.querySelectorAll("#tabs .tab")].find(t => t.textContent.trim() === "Opening hook");
    const before = e.getBoundingClientRect().top;
    tab.click(); void e.offsetWidth;
    const s = getComputedStyle(e), props = s.transitionProperty.split(",").map(s => s.trim());
    const durations = s.transitionDuration.split(",").map(s => parseFloat(s)*(s.trim().endsWith("ms")?1:1000));
    const transitions = props.map((prop,i) => ({ prop, ms: durations[i%durations.length] })).filter(t => /^(all|transform|width|height|translate|scale)$/.test(t.prop));
    const running=[],positions=[],start=performance.now();
    do{
      for(const a of e.getAnimations())running.push({ms:Number(a.effect?.getComputedTiming().endTime),keys:a.effect?.getKeyframes().flatMap(f=>Object.keys(f))||[]});
      const r=e.getBoundingClientRect();positions.push({ms:performance.now()-start,y:r.y,w:r.width});
      await new Promise(r=>setTimeout(r,25));
    }while(performance.now()-start<400);
    return {positions,reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, before, target: tab.getBoundingClientRect().top, transitions, running };
  });
  await settle(p);
  const after = await p.locator("#tabs .lens").evaluate(e => e.getBoundingClientRect().top);
  const bad = motion.running.filter(a => a.ms > 150 && a.keys.some(k => /^(transform|width|height|translate|scale)$/.test(k)));
  check(9, "tab lens moves without long reduced-motion animation", motion.reduced && Math.abs(after-motion.target)<2 && Math.abs(after-motion.before)>1 && !bad.length && motion.transitions.every(t => t.ms <= 150)&&motion.positions.filter(x=>x.ms>=175).every(x=>Math.abs(x.y-after)<1&&Math.abs(x.w-motion.positions.at(-1).w)<1), { ...motion, after });
  await triggerToast(p);
  const anim = await p.locator("#toast").evaluate(async e => {
    const a=[],positions=[],start=performance.now();
    do{
      for(const x of e.getAnimations())a.push(x.effect?.getKeyframes()||[]);
      const r=e.getBoundingClientRect();if(r.width)positions.push([r.x,r.y,r.width,r.height]);
      await new Promise(r=>setTimeout(r,25));
    }while(performance.now()-start<400);
    const s = getComputedStyle(e);
    return { frames: a, props: s.transitionProperty, durations: s.transitionDuration, hidden: e.hidden,
      transforms: a.some(frames=>["transform","translate","scale","rotate"].some(k=>new Set(frames.map(f=>f[k]).filter(v=>v!=null)).size>1))||positions.some(r=>r.some((v,i)=>Math.abs(v-positions.at(-1)[i])>1)) };
  });
  check(9, "toast has no transform animation", !anim.hidden && !anim.transforms, anim);
});
if (engine === "chromium") await probe(9, "reduced transparency", laptop, {}, async p => {
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name:"prefers-reduced-transparency",value:"reduce" }] });
  await openMenu(p);
  const s = await p.locator("#more-menu").evaluate(e => ({ reduced: matchMedia("(prefers-reduced-transparency: reduce)").matches, filter: getComputedStyle(e).backdropFilter, webkit: getComputedStyle(e).webkitBackdropFilter }));
  check(9, "reduced-transparency More is solid", shown(await menuVisible(p))&&s.reduced && s.filter === "none" && (!s.webkit || s.webkit === "none"), s);
  await cdp.detach();
}); else await probe(9,"native reduced transparency",laptop,{},async p=>{
  const native=await p.evaluate(()=>({reduce:matchMedia("(prefers-reduced-transparency: reduce)").matches,normal:matchMedia("(prefers-reduced-transparency: no-preference)").matches}));
  if(!native.reduce){skip(9,native.normal?"WebKit native preference is no-preference; Playwright cannot emulate reduced transparency":"WebKit does not expose the reduced-transparency media feature");return;}
  await openMenu(p);
  const s=await p.locator("#more-menu").evaluate(e=>({filter:getComputedStyle(e).backdropFilter,webkit:getComputedStyle(e).webkitBackdropFilter}));
  check(9,"native reduced-transparency More is solid",shown(await menuVisible(p))&&s.filter==="none"&&(!s.webkit||s.webkit==="none"),s);
});
for (const [name,key] of [["coach","KeyJ"],["sidebar","Backslash"]]) await probe(10,"rehearsal stage isolation "+name,laptop,{},async p=>{
    await p.locator("#rehearse").click();await settle(p);
    const before = [await expanded(p,"sidebar"),await expanded(p,"coach")];
    await p.keyboard.press(shortcut+"+"+key); await settle(p);
    const after = [await expanded(p,"sidebar"),await expanded(p,"coach")];
    check(10, name+" shortcut leaves layout unchanged", await running(p)&&before.join()==="false,false"&&before.join()===after.join(), { before,after });
});
if (engine === "chromium") await probe(11, "touch slide", phone, { touch:true }, async p => {
  const points = await p.evaluate(() => ["toggle-sidebar","toggle-coach"].map(id => {
    const e=document.getElementById(id),r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
    return {x,y,hit:e.contains(document.elementFromPoint(x,y)),initial:e.getAttribute("aria-expanded")};
  }));
  await p.evaluate(() => {
    window.walkToggles = [];
    window.walkTouch=[];
    for(const type of ["touchstart","touchmove","touchend","touchcancel"])document.addEventListener(type,e=>window.walkTouch.push({type,trusted:e.isTrusted,x:e.changedTouches[0]?.clientX,y:e.changedTouches[0]?.clientY}),{capture:true,passive:true});
    const observer = new MutationObserver(records => {
      for (const r of records) window.walkToggles.push({ id:r.target.id,old:r.oldValue });
    });
    for (const id of ["toggle-sidebar","toggle-coach"]) observer.observe(document.getElementById(id),{ attributes:true,attributeFilter:["aria-expanded"],attributeOldValue:true });
  });
  const cdp = await p.context().newCDPSession(p);
  const touch = (type, pt) => cdp.send("Input.dispatchTouchEvent",{ type,touchPoints:pt?[{ ...pt,id:1 }]:[] });
  await touch("touchStart",{x:points[0].x,y:points[0].y});
  for (let i=1;i<=8;i++) { await touch("touchMove",{x:points[0].x+(points[1].x-points[0].x)*i/8,y:points[0].y+(points[1].y-points[0].y)*i/8}); await wait(p,25); }
  await touch("touchEnd"); await settle(p);
  const state = await p.evaluate(() => {
    const end = Object.fromEntries(["toggle-sidebar","toggle-coach"].map(id => [id,document.getElementById(id).getAttribute("aria-expanded")]));
    // Ignore writes of the existing value; infer each actual transition from successive old values.
    const changes = window.walkToggles.filter((r,i,a) => r.old !== (a.slice(i+1).find(n => n.id===r.id)?.old ?? end[r.id]));
    return { end,changes,events:window.walkTouch };
  });
  check(11,"slide activates only Coach once",points.every(p=>p.hit&&p.initial==="false")&&state.end["toggle-sidebar"]==="false" && state.end["toggle-coach"]==="true" && state.changes.length===1 && state.changes[0].id==="toggle-coach" && state.events.some(e=>e.type==="touchstart"&&e.trusted) && state.events.some(e=>e.type==="touchend"&&e.trusted) && !state.events.some(e=>e.type==="touchcancel"),{points,...state});
  await cdp.detach();
}); else skip(11,"WebKit Playwright cannot dispatch a native multi-step touch gesture");
const liveInit = () => {
  window.walkAnnouncements = [];
  const selector = '[aria-live]:not([aria-live="off"]),[role="status"],[role="log"],[role="alert"]';
  const previous=new WeakMap();
  for(const e of document.querySelectorAll(selector))previous.set(e,e.textContent.trim());
  const record=e=>{
    if(!e)return;
    const text=e.textContent.trim(),old=previous.get(e);
    previous.set(e,text);
    if(!text||text===old||e.closest('[inert],[hidden],[aria-hidden="true"],[aria-live="off"]'))return;
    for(let n=e;n;n=n.parentElement){
      const s=getComputedStyle(n);
      if(s.display==="none"||s.visibility==="hidden")return;
    }
    window.walkAnnouncements.push({text,old,polite:e.getAttribute("aria-live")==="polite"||(!e.hasAttribute("aria-live")&&["status","log"].includes(e.getAttribute("role"))),coach:!!e.closest("#coach"),id:e.id,time:performance.now()});
  };
  new MutationObserver(records=>{
    const regions=new Set();
    for(const r of records){
      const target=r.target.nodeType===1?r.target:r.target.parentElement;
      if(target?.closest(selector))regions.add(target.closest(selector));
      for(const n of r.addedNodes)if(n.nodeType===1){
        if(n.matches(selector))regions.add(n);
        n.querySelectorAll(selector).forEach(e=>regions.add(e));
      }
    }
    regions.forEach(record);
  }).observe(document.body,{subtree:true,childList:true,characterData:true});
};
const normText=s=>s.replace(/\s+/g," ").trim();
function semanticParagraphs(snapshot){
  const paragraphs=[];
  let indent=-1;
  for(const line of snapshot.split("\n")){
    const m=line.match(/^(\s*)- paragraph(?::\s*(.*))?$/);
    if(m){indent=m[1].length;paragraphs.push(m[2]||"");continue;}
    if(indent<0)continue;
    const child=line.match(/^(\s*)- text:\s*(.*)$/);
    if(child&&child[1].length>indent){paragraphs[paragraphs.length-1]+=" "+child[2];continue;}
    if(line.trim()&&line.search(/\S/)<=indent)indent=-1;
  }
  return paragraphs.map(t=>normText(t.replace(/^"(.*)"$/,"$1")));
}
const sameParagraphs=(expected,actual)=>expected.length>0&&expected.length===actual.length&&expected.every((t,i)=>t===actual[i]);
// Browser-native Chromium AX inspection: compare text leaves inside the script's actual paragraphs.
// Playwright's ariaSnapshot is an independent DOM/ARIA semantic model, used in both engines.
async function nativeParagraphs(p){
  const session=await p.context().newCDPSession(p);
  try{
    const {root}=await session.send("DOM.getDocument");
    const {nodeIds}=await session.send("DOM.querySelectorAll",{nodeId:root.nodeId,selector:"#col p"});
    const ids=[];
    for(const nodeId of nodeIds){const {node}=await session.send("DOM.describeNode",{nodeId});ids.push(node.backendNodeId);}
    const {nodes}=await session.send("Accessibility.getFullAXTree");
    const byId=new Map(nodes.map(n=>[n.nodeId,n]));
    const collect=n=>{
      if(!n)return [];
      if(!n.ignored&&n.role?.value==="StaticText")return [n.name?.value||""];
      return (n.childIds||[]).flatMap(id=>collect(byId.get(id)));
    };
    return ids.map(id=>normText(collect(nodes.find(n=>n.backendDOMNodeId===id&&n.role?.value==="paragraph")).join(" ")).replace(/\s+([,.;!?])/g,"$1"));
  }finally{await session.detach();}
}
await probe(12,"rehearsal accessibility",laptop,{},async p => {
  await p.evaluate(liveInit);
  const baseline=await p.locator("#col").ariaSnapshot();
  const expected=await p.locator("#col p").evaluateAll(es=>es.map(e=>e.textContent.replace(/\s+/g," ").trim()));
  const nativeBefore=engine==="chromium"?await nativeParagraphs(p):null;
  await p.locator("#rehearse").click();
  await p.waitForFunction(() => document.querySelector("#col .w.miss"),null,{timeout:6000});
  const ax = await p.locator("#col").ariaSnapshot();
  const actual=semanticParagraphs(ax);
  check(12,"semantic accessibility tree exposes whole words",sameParagraphs(expected,semanticParagraphs(baseline))&&sameParagraphs(expected,actual),{expected,actual,tree:ax.slice(0,1200)});
  if(engine==="chromium"){
    const nativeAfter=await nativeParagraphs(p);
    check(12,"native Chromium AX exposes whole words",sameParagraphs(expected,nativeBefore)&&sameParagraphs(expected,nativeAfter),{expected,nativeBefore,nativeAfter});
  }else skip(12,"WebKit Playwright exposes semantic ARIA snapshots, not the native platform AX tree");
  await wait(p,300);
  const data = await p.evaluate(() => ({ word:document.querySelector("#col .w.miss").textContent, title:document.querySelector("#col .w.miss").title, announcements:window.walkAnnouncements }));
  const word=data.word.replace(/[^\p{L}\p{N}]+/gu,"").toLowerCase();
  const match = data.announcements.some(a=>a.polite&&a.text!==a.old&&(a.text.toLowerCase().includes(word)||/miss|wrong|incorrect/i.test(a.text)));
  check(12,"miss is announced in a polite live region",match,data);
});
await probe(12,"coach reply while closed",laptop,{},async p => {
  await p.evaluate(liveInit);
  await p.locator("#toggle-coach").click(); await settle(p);
  const count = await p.locator("#thread .said-coach").count();
  await p.evaluate(() => window.lookDemo.send("Please review this rehearsal"));
  // A fresh profile has the free AI off: the outcome is a reply, the coach's error or its offer, and each must be announced.
  await p.waitForFunction(n => document.querySelectorAll("#thread .said-coach").length>n||!!document.querySelector("#thread .coach-error, #thread .coach-offer"),count,{timeout:4000});
  await wait(p,300);
  const reply = await p.locator("#thread .coach-error p, #thread .coach-offer p, #thread .said-coach").last().textContent();
  const entries = await p.evaluate(() => window.walkAnnouncements);
  check(12,"closed coach reply appears in external live region",await expanded(p,"coach")==="false" && entries.some(e => !e.coach && e.text.includes(reply)&&!e.old?.includes(reply)),{reply,entries});
});
await probe(13,"More opens on press",laptop,{},async p => {
  const r = await p.locator("#more").boundingBox();
  await p.mouse.move(r.x+r.width/2,r.y+r.height/2);
  await p.mouse.down();
  try {
    const down = await p.locator("#more-menu").evaluate(e => ({ hidden:e.hidden,expanded:document.querySelector("#more").getAttribute("aria-expanded") }));
    check(13,"mouse down opens More before release",!down.hidden && down.expanded==="true",down);
  } finally { await p.mouse.up(); }
  await settle(p);
  const s = await menuVisible(p);
  check(13,"mouse up leaves More open",shown(s),s);
});
for (const vp of [laptop,phone]) await probe(14,"Rename from More "+vp.width,vp,{touch:vp===phone},async p => {
  await openMenu(p);
  const rename = p.getByRole("menuitem",{name:"Rename tab",exact:true});
  const count = await rename.count();
  check(14,"More contains Rename tab menuitem",count===1,{count,menu:await p.locator("#more-menu").ariaSnapshot()});
  if (count===1) {
    const selected=await p.locator("#tabs .tab[aria-current=page]").textContent();
    if(vp===phone)await rename.tap();else await rename.click();
    await settle(p);
    const state=await p.evaluate(()=>({focus:!!document.activeElement.matches("#tabs .tab[aria-current=page] input"),value:document.activeElement.value,side:document.querySelector("#toggle-sidebar").getAttribute("aria-expanded")}));
    check(14,"Rename tab focuses current name and opens sidebar",state.focus&&state.value===selected.trim()&&state.side==="true",{selected,...state});
  }
});
await probe(21,"resize during rehearsal",laptop,{},async p => {
  await p.locator("#rehearse").click(); await settle(p);
  const started=await running(p);
  await p.setViewportSize(phone); await settle(p);
  const during=await running(p);
  await p.keyboard.press("Escape"); await settle(p);
  const state = await p.evaluate(() => {
    const r = document.querySelector("#slab").getBoundingClientRect();
    const side = document.querySelector("#toggle-sidebar").getAttribute("aria-expanded")==="true";
    const coach = document.querySelector("#toggle-coach").getAttribute("aria-expanded")==="true";
    const exposed = [...document.querySelectorAll("#coach .said-coach,#coach .said-me,#coach h2")].flatMap(e => {
      const range = document.createRange(); range.selectNodeContents(e);
      return [...range.getClientRects()].filter(t => t.right > Math.max(0,r.right) && t.left < innerWidth && t.bottom > 0 && t.top < innerHeight && document.querySelector("#coach").contains(document.elementFromPoint(Math.min(innerWidth-1,(Math.max(t.left,r.right)+Math.min(t.right,innerWidth))/2),(t.top+t.bottom)/2))).map(t=>({text:e.textContent,left:t.left,right:t.right}));
    });
    const cs=getComputedStyle(document.documentElement), parked=-(parseFloat(cs.getPropertyValue("--bevel"))+parseFloat(cs.getPropertyValue("--r-slab")||cs.getPropertyValue("--radius-slab")));
    return {side,coach,left:r.left,parked,right:r.right,exposed,width:innerWidth,mode:document.querySelector("#app").dataset.mode,sideInert:document.querySelector("#sidebar").inert,coachInert:document.querySelector("#coach").inert};
  });
  check(21,"restored phone layout is valid",started&&during&&!state.mode&&state.width===390&&!(state.side&&state.coach)&&state.sideInert===!state.side&&state.coachInert===!state.coach&&(state.side||state.coach||Math.abs(state.left-state.parked)<=1)&&!state.exposed.length,{started,during,...state});
});
await probe(22,"long tab name",laptop,{},async p => {
  const name = "A long tab name that should stay on one line and be clipped!".padEnd(60,"x").slice(0,60);
  const tab = p.locator("#tabs .tab").nth(1);
  await renameTab(p,tab,name);
  const state = await tab.evaluate(e => {
    const s = getComputedStyle(e), children = [...e.children];
    const clip = [e,...children].find(n => n.scrollWidth>n.clientWidth && getComputedStyle(n).textOverflow==="ellipsis"&&getComputedStyle(n).whiteSpace==="nowrap"&&["hidden","clip"].includes(getComputedStyle(n).overflowX));
    return {name:e.getAttribute("aria-label"),shown:e.textContent,title:e.title,height:e.getBoundingClientRect().height,others:[...document.querySelectorAll("#tabs .tab")].filter(n=>n!==e).map(n=>n.getBoundingClientRect().height),scroll:e.scrollWidth,client:e.clientWidth,ellipsis:s.textOverflow,clipped:!!clip};
  });
  // The name is cut at a word with "…" (CopyName) or clipped by the browser; either way it keeps one line and its full name.
  const cut = state.shown.endsWith("…") && name.startsWith(state.shown.slice(0,-1).trimEnd()) && state.scroll<=state.client;
  check(22,"60-character tab stays single-line with ellipsis and title",state.name===name && state.title===name && state.others.every(h=>Math.abs(h-state.height)<1) && (state.clipped||cut),state);
});
await probe(23,"iPad mini coach",mini,{touch:true},async p => {
  await layout(p,"sheet");
  const before = await p.locator("#slab").evaluate(e=>({width:e.getBoundingClientRect().width,left:e.getBoundingClientRect().left}));
  await p.tap("#toggle-coach"); await settle(p);
  const state = await p.evaluate(() => ({ width:document.querySelector("#col").getBoundingClientRect().width,slab:document.querySelector("#slab").getBoundingClientRect().width,left:document.querySelector("#slab").getBoundingClientRect().left,coach:document.querySelector("#toggle-coach").getAttribute("aria-expanded"),coachInert:document.querySelector("#coach").inert }));
  check(23,"coach preserves readable column or slides full slab",state.coach==="true"&&!state.coachInert&&(state.width>=340||(state.slab>=before.width-1&&Math.abs(state.left-before.left)>1)),{before,...state});
});

// Round 2 acceptance walk. Fresh pages isolate failures from one another;
// all geometry/input assertions use the live prototype, not a mock.
const ipad = {width:1180,height:820};
const r2 = (n,label,vp,opts,fn) => probe("item "+n,label,vp,opts,fn);
const rc = (n,label,condition,observed) => check("item "+n,label,condition,observed);
const center = async (p,sel,dy=0) => p.locator(sel).evaluate((e,dy)=>{
  const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2+dy;
  const hit=document.elementFromPoint(x,y);
  return {x,y,hit:!!hit&&e.contains(hit),target:hit?.closest("button")?.id||hit?.tagName,rect:[r.x,r.y,r.width,r.height]};
},dy);
const menuState = async (p,sel) => p.locator(sel).evaluate(e=>{
  const r=e.getBoundingClientRect(),s=getComputedStyle(e);
  return {shown:!e.hidden&&s.display!=="none"&&s.visibility==="visible"&&+s.opacity>.95,
    insets:[r.left,r.top,innerWidth-r.right,innerHeight-r.bottom],rect:[r.x,r.y,r.width,r.height]};
});
for(const vp of [smallPhone,phone]){
  await r2(1,vp.width+" rehearsal controls",vp,{touch:true},async p=>{
    await p.tap("#rehearse");await settle(p);
    const state=await p.evaluate(()=>{
      const a=document.querySelector("#listening").getBoundingClientRect(),b=document.querySelector("#toolbar").getBoundingClientRect();
      const gap=Math.max(a.left-b.right,b.left-a.right,a.top-b.bottom,b.top-a.bottom);
      const visible=[...document.querySelectorAll("#toolbar .seg")].filter(e=>{
        const s=getComputedStyle(e);return s.display!=="none"&&s.visibility==="visible"&&+s.opacity>.05;
      }).map(e=>e.id);
      return {gap,listening:a.toJSON(),toolbar:b.toJSON(),visible};
    });
    const hits=await touchTargets(p,state.visible.map(id=>"#"+id),true);
    rc(1,vp.width+" listening and toolbar separated by 8px",await running(p)&&shown(await surface(p,"#listening"))&&state.gap>=7.99,state);
    rc(1,vp.width+" visible rehearsal controls retain 44px targets",await running(p)&&state.visible.includes("rehearse")&&hits.every(h=>h.fits&&h.hits.every(x=>x.ok)),hits);
  });
  await r2(1,vp.width+" menu insets and Settings",vp,{touch:true},async p=>{
    await p.tap("#more");await settle(p);
    const more=await menuState(p,"#more-menu");
    rc(1,vp.width+" More has 8px viewport inset",more.shown&&more.insets.every(x=>x>=7.99),more);
    await p.keyboard.press("Escape");await settle(p);
    await layout(p,"side");await p.tap("#account");await settle(p);
    const account=await menuState(p,"#account-menu");
    rc(1,vp.width+" Account has 8px viewport inset",account.shown&&account.insets.every(x=>x>=7.99),account);
    // Settings is a real screen now: the menu item opens it.
    if(!account.shown){await p.locator("#account").focus();await p.keyboard.press("Enter");await settle(p);}
    const settings=p.locator("#account-menu").getByRole("menuitem",{name:"Settings",exact:true});
    await settings.evaluate(e=>e.click());
    await p.waitForFunction(()=>location.hash.startsWith("#/settings"),null,{timeout:3000}).catch(()=>{});
    const hash=await p.evaluate(()=>location.hash);
    rc(1,vp.width+" Settings opens the settings screen",/^#\/settings/.test(hash),{hash});
    await p.getByRole("button",{name:"Close settings"}).click();await p.waitForSelector("#toolbar");await settle(p);
  });
}
for(const name of ["sidebar","coach"])await r2(2,"phone touch close "+name,phone,{touch:true},async p=>{
  await p.tap("#toggle-"+name);await settle(p);
  const opened=await expanded(p,name)==="true";
  await p.tap("#close-"+name);await settle(p);
  const state={opened,expanded:await expanded(p,name),focus:await currentFocus(p)};
  rc(2,"touch close "+name+" restores opener",state.opened&&state.expanded==="false"&&state.focus==="toggle-"+name,state);
});
for(const vp of [laptop,ipad])for(const name of ["sidebar","coach"])await r2(2,vp.width+" Escape "+name,vp,{},async p=>{
  await layout(p,name==="sidebar"?"side":"coach");
  await p.locator(name==="sidebar"?"#tabs .tab[aria-current=page]":"#composer input").focus();
  const before=await p.evaluate(name=>document.getElementById(name).contains(document.activeElement),name);
  await p.keyboard.press("Escape");await settle(p);
  const state={before,expanded:await expanded(p,name),focus:await currentFocus(p)};
  rc(2,vp.width+" Escape "+name+" closes and restores opener",before&&state.expanded==="false"&&state.focus==="toggle-"+name,state);
});
for(const key of ["Tab","Shift+Tab"])await r2(2,"More "+key,laptop,{},async p=>{
  await p.focus("#more");await p.keyboard.press("Enter");await settle(p);
  const opened=shown(await menuVisible(p));
  // Record synchronous focus changes too, so a transient menu-item focus cannot pass.
  await p.evaluate(()=>{
    window.r2Focus=[];
    const record=e=>window.r2Focus.push({id:e.id||e.tagName,menu:!!e.closest("#more-menu")});
    document.addEventListener("focusin",e=>record(e.target),true);
  });
  await p.keyboard.press(key);
  const samples=[await currentFocus(p)];
  await wait(p,50);samples.push(await currentFocus(p));
  await wait(p,250);samples.push(await currentFocus(p));
  const events=await p.evaluate(()=>window.r2Focus);
  const state={opened,samples,events,closed:await closedSurface(p,"#more-menu")};
  rc(2,key+" closes More and retains opener immediately",opened&&state.closed&&samples.every(x=>x==="more")&&!events.some(e=>e.menu||e.id==="BODY"),state);
});
await r2(2,"More outside click",laptop,{},async p=>{
  await openMenu(p);
  const opened=shown(await menuVisible(p));
  const point=await p.evaluate(()=>{
    const slab=document.querySelector("#slab").getBoundingClientRect();
    for(let y=Math.min(innerHeight-30,slab.bottom-30);y>slab.top+100;y-=30)
      for(let x=slab.left+30;x<slab.right-30;x+=30){
        const e=document.elementFromPoint(x,y);
        if(e?.closest("#slab")&&!e.closest("button,a,input,textarea,[tabindex],[contenteditable]"))return {x,y,target:e.id||e.tagName};
      }
    return null;
  });
  if(point)await p.mouse.click(point.x,point.y);
  await wait(p,300);
  const state={point,opened,closed:await closedSurface(p,"#more-menu"),focus:await currentFocus(p)};
  rc(2,"outside slab click closes More and restores opener",!!point&&opened&&state.closed&&state.focus==="more",state);
});
await r2(3,"long mouse press More",laptop,{},async p=>{
  const pt=await center(p,"#more");await p.mouse.move(pt.x,pt.y);await p.mouse.down();
  try{await wait(p,1800);}finally{await p.mouse.up();}
  await settle(p);
  const state={pt,menu:await menuState(p,"#more-menu"),expanded:await attr(p,"#more","aria-expanded")};
  rc(3,"1800ms hold leaves More open on release",pt.hit&&state.menu.shown&&state.expanded==="true",state);
});
for(const vp of [phone,ipad])await r2(3,vp.width+" Account lower-edge touch",vp,{touch:true},async p=>{
  await layout(p,"side");
  const pt=await center(p,"#account",20);
  await p.touchscreen.tap(pt.x,pt.y);await settle(p);
  const state={pt,menu:await menuState(p,"#account-menu"),expanded:await attr(p,"#account","aria-expanded"),toast:await surface(p,"#toast")};
  rc(3,vp.width+" Account +20px touch opens without selecting item",pt.hit&&state.menu.shown&&state.expanded==="true"&&state.toast.hidden,state);
});
if(engine==="chromium")await r2(3,"Close Coach lower-edge touch",phone,{touch:true},async p=>{
  await p.tap("#toggle-coach");await settle(p);
  const opened=await expanded(p,"coach")==="true",pt=await center(p,"#close-coach",20);
  await p.touchscreen.tap(pt.x,pt.y);await settle(p);
  const state={opened,pt,expanded:await expanded(p,"coach")};
  rc(3,"Close Coach +20px activates",opened&&pt.hit&&state.expanded==="false",state);
});
for(const input of ["mouse","touch"]) {
  if(input==="touch"&&engine!=="chromium"){skip("item 3","WebKit Playwright has trusted taps but no multi-step native touch dispatch; mouse slide still exercised");continue;}
  for(const release of ["outside","coach"])await r2(3,input+" slide release "+release,phone,{touch:input==="touch"},async p=>{
    const start=await center(p,"#toggle-sidebar"),end=await center(p,"#toggle-coach");
    const bar=await p.locator("#toolbar").boundingBox(),outside={x:end.x,y:bar.y+bar.height+60};
    await p.evaluate(()=>{
      window.r2Changes=[];window.r2Pointer=[];
      const observer=new MutationObserver(rs=>rs.forEach(r=>window.r2Changes.push({id:r.target.id,old:r.oldValue})));
      for(const id of ["toggle-sidebar","toggle-coach"])observer.observe(document.getElementById(id),{attributes:true,attributeOldValue:true,attributeFilter:["aria-expanded"]});
      for(const type of ["pointerdown","pointerup","pointercancel"])document.addEventListener(type,e=>window.r2Pointer.push({type,trusted:e.isTrusted,pointer:e.pointerType,x:e.clientX,y:e.clientY}),true);
    });
    const cdp=input==="touch"?await p.context().newCDPSession(p):null;
    try{
      if(cdp){
        const send=(type,pt)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:pt?[{x:pt.x,y:pt.y,id:1}]:[]});
        await send("touchStart",start);
        for(let i=1;i<=8;i++)await send("touchMove",{x:start.x+(end.x-start.x)*i/8,y:start.y+(end.y-start.y)*i/8});
        if(release==="outside")for(let i=1;i<=4;i++)await send("touchMove",{x:end.x,y:end.y+(outside.y-end.y)*i/4});
        await send("touchEnd");
      }else{
        await p.mouse.move(start.x,start.y);await p.mouse.down();
        try{await p.mouse.move(end.x,end.y,{steps:8});if(release==="outside")await p.mouse.move(outside.x,outside.y,{steps:4});}
        finally{await p.mouse.up();}
      }
      await settle(p);
      const state=await p.evaluate(()=>{
        const end=Object.fromEntries(["toggle-sidebar","toggle-coach"].map(id=>[id,document.getElementById(id).getAttribute("aria-expanded")]));
        const changes=window.r2Changes.filter((r,i,a)=>r.old!==(a.slice(i+1).find(n=>n.id===r.id)?.old??end[r.id]));
        return {end,changes,pointer:window.r2Pointer};
      });
      const expected=release==="coach";
      const trusted=type=>state.pointer.some(e=>e.type===type&&e.trusted&&e.pointer===input);
      rc(3,input+" release "+release+" activates "+(expected?"Coach exactly once":"neither panel"),start.hit&&end.hit&&trusted("pointerdown")&&trusted("pointerup")&&!trusted("pointercancel")&&state.end["toggle-sidebar"]==="false"&&state.end["toggle-coach"]===String(expected)&&(expected?state.changes.length===1&&state.changes[0].id==="toggle-coach":state.changes.length===0),{start,destination:end,outside,...state});
    }finally{if(cdp)await cdp.detach();}
  });
}
await r2(3,"More keyboard release",laptop,{},async p=>{
  await p.focus("#more");await p.keyboard.press("Enter");
  const down=await p.locator("#toolbar .seg[data-down]").evaluateAll(es=>es.map(e=>e.id));
  await settle(p);
  const after=await p.locator("#toolbar .seg[data-down]").evaluateAll(es=>es.map(e=>e.id));
  rc(3,"Enter opens More without stuck pressed state",shown(await menuVisible(p))&&!down.length&&!after.length,{down,after,menu:await menuState(p,"#more-menu")});
});
await r2(3,"rapid lens repress",laptop,{},async p=>{
  // Start with the sidebar closed so the first release opens it, without hiding the toolbar.
  await layout(p,"coach");
  const first=await center(p,"#toggle-sidebar"),next=await center(p,"#more");
  await p.evaluate(()=>{
    window.r2Lens=[];window.r2LensInput=[];
    const l=document.querySelector("#toolbar .press-lens");
    for(const type of ["pointerdown","pointerup"])document.addEventListener(type,e=>window.r2LensInput.push({type,id:e.target.closest(".seg")?.id,ms:performance.now()}),true);
    let stop=false;window.r2StopLens=()=>{stop=true;};
    function sample(t){
      const s=getComputedStyle(l),m=s.transform==="none"?0:new DOMMatrix(s.transform).m41;
      window.r2Lens.push({t,x:m,opacity:+s.opacity});
      if(!stop)requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await p.mouse.move(first.x,first.y);await p.mouse.down();
  await p.waitForFunction(()=>+getComputedStyle(document.querySelector("#toolbar .press-lens")).opacity>.5);
  await p.mouse.up();
  await p.mouse.move(next.x,next.y);await p.mouse.down();
  try{await wait(p,300);}finally{await p.mouse.up();}
  const state=await p.evaluate(()=>{
    window.r2StopLens();
    const events=window.r2LensInput,up=events.find(e=>e.type==="pointerup"&&e.id==="toggle-sidebar"),down=events.find(e=>e.type==="pointerdown"&&e.id==="more");
    const frames=window.r2Lens.filter(e=>up&&e.t>=up.ms-30);
    const jumps=frames.slice(1).map((f,i)=>({from:frames[i],to:f,delta:Math.abs(f.x-frames[i].x),speed:Math.abs(f.x-frames[i].x)/Math.max(1,f.t-frames[i].t)})).filter(j=>j.from.opacity>.05&&j.to.opacity>.05);
    return {events,delay:up&&down?down.ms-up.ms:null,frames:frames.length,visiblePairs:jumps.length,worst:jumps.sort((a,b)=>b.speed-a.speed)[0]};
  });
  // A visible lens travels on its spring (peak ~2.1 px/ms over this distance); a jump is one frame covering the whole gap
  // (>12 px/ms). The sampler's rAF can run before or after the spring's write, so one sample may hold two steps: allow 5.
  rc(3,"visible lens travels, never jumps, on rapid repress",first.hit&&next.hit&&state.delay!==null&&state.delay<=60&&state.visiblePairs>0&&state.worst.speed<=5,state);
});
// Tabs by their visible name: the prototype keys them "main"/"hook", the app by stored script ids.
for(const [label,name] of [["main","Main pitch"],["hook","Opening hook"]])await r2(4,"cancel new tab from "+label,laptop,{},async p=>{
  const tab=p.locator("#tabs .tab",{hasText:name}).first();
  const id=await tab.getAttribute("data-id");
  await tab.click();await settle(p);
  const before=await scriptIdentity(p),count=await p.locator("#tabs .tab").count();
  const selectedBefore=await tab.getAttribute("aria-current");
  await p.click("#add-tab");await settle(p);
  const created=await p.locator("#tabs .tab").count()===count+1;
  const rename=p.locator("#tabs input");
  const editing=await rename.count()===1&&await rename.evaluate(e=>e===document.activeElement);
  if(editing)await p.keyboard.press("Escape");await settle(p);
  const state={label,id,selectedBefore,created,editing,count,afterCount:await p.locator("#tabs .tab").count(),selected:await p.locator("#tabs .tab[aria-current=page]").evaluateAll(es=>es.map(e=>e.dataset.id)),scriptRestored:before===await scriptIdentity(p)};
  rc(4,"cancel restores "+label+" and its script",selectedBefore==="page"&&created&&editing&&state.afterCount===count&&state.selected.join()===id&&state.scriptRestored,state);
});
await r2(5,"current rehearsal accessible name",laptop,{},async p=>{
  const button=p.locator("#rehearse");
  const before=await button.ariaSnapshot();
  const exact=async name=>await p.getByRole("button",{name,exact:true}).and(button).count()===1;
  const first=await exact("Rehearse");
  await button.click();
  // A real take opens its session first; the name must change within a few frames.
  try{await p.waitForFunction(()=>document.querySelector("#app").dataset.mode==="rehearse",null,{timeout:120});}catch{}
  const immediate=await button.ariaSnapshot(),immediateExact=await exact("Stop");
  await settle(p);
  const during=await button.ariaSnapshot(),second=await exact("Stop");
  rc(5,"accessible name is Rehearse then Stop",first&&await running(p)&&immediateExact&&second,{before,immediate,during,first,immediateExact,second});
});
await r2(6,"icon opacity crossfade",laptop,{},async p=>{
  await p.click("#rehearse");
  await p.waitForFunction(()=>document.querySelector("#app").dataset.mode==="rehearse",null,{timeout:2000});
  const state=await p.locator("#rehearse .mic,#rehearse .stop").evaluateAll(es=>es.map(e=>{
    const s=getComputedStyle(e),props=s.transitionProperty.split(",").map(x=>x.trim()),dur=s.transitionDuration.split(",").map(x=>parseFloat(x)*(x.trim().endsWith("ms")?1:1000));
    return {icon:e.classList.contains("mic")?"mic":"stop",props,dur,opacityMs:Math.max(0,...props.map((x,i)=>["all","opacity"].includes(x)?dur[i%dur.length]:0))};
  }));
  rc(6,"both icons transition opacity for at least 120ms",await running(p)&&state.length===2&&state.every(e=>e.opacityMs>=120),state);
});
await r2(7,"live reduced motion",laptop,{},async p=>{
  const cdp=engine==="chromium"?await p.context().newCDPSession(p):null;
  const reduce=()=>cdp?cdp.send("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]}):p.emulateMedia({reducedMotion:"reduce"});
  try{
    await p.click("#rehearse");await wait(p,1500);
    const started=await running(p);await reduce();
    const motion=await p.evaluate(async()=>{
      const start=performance.now(),bad=[],seen=new Set();let frames=0;
      while(performance.now()-start<1800){
        await new Promise(r=>requestAnimationFrame(r));frames++;
        if(performance.now()-start<300)continue;
        for(const a of document.getAnimations()){
          const e=a.effect, target=e?.target;
          if(a.playState!=="running"||!target?.closest?.("#col"))continue;
          const duration=Number(e.getTiming().duration),keys=e.getKeyframes();
          if(duration>150&&new Set(keys.map(k=>k.transform).filter(v=>v!=null)).size>1&&!seen.has(a)){
            seen.add(a);bad.push({duration,target:target.className,ms:performance.now()-start});
          }
        }
      }
      return {frames,bad,reduced:matchMedia("(prefers-reduced-motion: reduce)").matches};
    });
    rc(7,"live reduce stops long word transforms",started&&motion.reduced&&motion.frames>10&&!motion.bad.length,motion);
    await p.keyboard.press("Escape");await settle(p);
    const layoutState=await p.evaluate(async()=>{
      const app=document.querySelector("#app"),button=document.querySelector("#toggle-coach");
      const read=()=>["--side","--ai"].map(k=>parseFloat(getComputedStyle(app).getPropertyValue(k)));
      const before=read(),target=button.getAttribute("aria-expanded")==="true"?0:1;
      button.click();const start=performance.now(),samples=[];
      while(performance.now()-start<350){
        await new Promise(r=>requestAnimationFrame(r));samples.push({ms:performance.now()-start,values:read()});
      }
      return {before,target,samples};
    });
    const values=layoutState.samples;
    const expected=[layoutState.before[0],layoutState.target];
    rc(7,"reduced layout reaches target within one frame",values.length>2&&Math.abs(layoutState.before[1]-layoutState.target)>.5&&values.every(s=>s.values.every((v,i)=>Math.abs(v-expected[i])<=.002)),{before:layoutState.before,target:expected,first:values[0],last:values.at(-1),moving:values.filter(s=>s.values.some((v,i)=>Math.abs(v-expected[i])>.002)).slice(0,5)});
  }finally{if(cdp)await cdp.detach();}
});
await r2(8,"live resize preserves reading anchor",laptop,{q:"?scheme=light&layout=main"},async p=>{
  const setup=await p.evaluate(()=>{
    const s=document.querySelector("#script"),col=document.querySelector("#col"),ps=[...col.querySelectorAll("p")];
    // Ensure the third paragraph can actually be scrolled to on a wide display.
    // Only extend the isolated test document when the stock script is too short.
    const target=ps[2],original=[...col.querySelectorAll("h3,p")];
    const needed=target.getBoundingClientRect().top-s.getBoundingClientRect().top-20;
    if(s.scrollHeight-s.clientHeight<needed+20)for(const el of original)col.append(el.cloneNode(true));
    const r=target.getBoundingClientRect();
    s.scrollTop+=r.top-s.getBoundingClientRect().top-20;
    return {target:2,scrollTop:s.scrollTop,max:s.scrollHeight-s.clientHeight,extended:col.querySelectorAll("p").length>ps.length};
  });
  await settle(p);
  const measure=()=>{
    const script=document.querySelector("#script"),slab=document.querySelector("#slab").getBoundingClientRect(),col=document.querySelector("#col");
    const top=script.getBoundingClientRect().top+1,edge=slab.right-20;
    const blocks=[...col.querySelectorAll("p")];
    const first=blocks.findIndex(e=>e.getBoundingClientRect().bottom>top);
    const walker=document.createTreeWalker(col,NodeFilter.SHOW_TEXT);
    let right=-Infinity,n;
    while(n=walker.nextNode()){
      if(!n.textContent.trim())continue;
      const range=document.createRange();range.selectNodeContents(n);
      for(const r of range.getClientRects())if(r.width&&r.height)right=Math.max(right,r.right);
    }
    return {scroll:script.scrollWidth,client:script.clientWidth,right:Number.isFinite(right)?right:null,edge,first,scrollTop:script.scrollTop,width:innerWidth,slabWidth:slab.width};
  };
  const before=await p.evaluate(measure);
  await p.evaluate(source=>{
    const read=new Function("return ("+source+")")();
    window.r2Resize=[];const start=performance.now();
    function sample(){window.r2Resize.push({ms:performance.now()-start,...read()});if(performance.now()-start<1050)requestAnimationFrame(sample);}
    document.querySelector("#toggle-coach").click();sample();
  },measure.toString());
  await wait(p,60);await p.setViewportSize({width:1280,height:900});
  await settle(p);
  const samples=await p.evaluate(()=>window.r2Resize),after=await p.evaluate(measure);
  const bad=samples.filter(x=>x.scroll>x.client+1||x.right===null||x.right>x.edge+1);
  const worst=bad.sort((a,b)=>Math.max(b.scroll-b.client,b.right-b.edge)-Math.max(a.scroll-a.client,a.right-a.edge))[0];
  const resized=samples.find(s=>s.width===1280);
  rc(8,"live resize has no overflow or text beyond slab edge",before.width===1440&&!!resized&&resized.ms<300&&samples.length>=10&&!bad.length&&after.scroll<=after.client+1&&after.right<=after.edge+1,{before,after,resized,worst,frames:samples.length,bad:bad.length});
  rc(8,"live resize preserves first visible block within one",setup.scrollTop>0&&Math.abs(before.first-setup.target)<=1&&after.width===1280&&Math.abs(after.first-before.first)<=1,{setup,before,after});
});
for(const [vp,scheme] of [[phone,"dark"],[laptop,"light"]])await r2(9,vp.width+" "+scheme+" scrolled mask",vp,{q:"?scheme="+scheme},async p=>{
  await p.evaluate(()=>{
    const s=document.querySelector("#script"),col=document.querySelector("#col");
    if(s.scrollHeight-s.clientHeight<150)for(const e of [...col.querySelectorAll("h3,p")])col.append(e.cloneNode(true));
    s.scrollTop=150;
  });await settle(p);
  const state=await p.evaluate(()=>{
    const slab=document.querySelector("#slab"),s=document.querySelector("#script"),pseudo=getComputedStyle(slab,"::before"),style=getComputedStyle(s);
    const transparent=c=>c==="transparent"||/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(c)||/\/\s*0(?:\.0+)?%?\s*\)$/.test(c);
    const mask=style.maskImage&&style.maskImage!=="none"?style.maskImage:style.webkitMaskImage;
    // Split top-level gradient stops, retaining commas inside color functions.
    const split=x=>{let depth=0,part="",out=[];for(const c of x){if(c===","&&depth===0){out.push(part.trim());part="";continue;}if(c==="(")depth++;if(c===")")depth--;part+=c;}out.push(part.trim());return out;};
    const stops=mask?.startsWith("linear-gradient(")?split(mask.slice(16,-1)).filter(x=>!/^(?:-?[\d.]+deg|to )/.test(x)):[];
    const color=x=>x.match(/^(?:[a-z-]+\([^)]*\)|#[\da-f]+|[a-z]+)/i)?.[0]||"";
    const alpha=x=>{const c=color(x);if(transparent(c))return 0;const m=c.match(/(?:rgba\([^,]+,[^,]+,[^,]+,|\/)\s*([\d.]+)(%)?\s*\)$/);return m?Number(m[1])/(m[2]?100:1):1;};
    const firstOpaque=stops.findIndex(x=>alpha(x)>=1);
    const topStops=stops.slice(0,2).map(stop=>Number(stop.match(/\s([\d.]+)px$/)?.[1]));
    const belowViewport=s.getBoundingClientRect().bottom-innerHeight;
    const bottomStops=stops.slice(-2).reverse().map(stop=>Number(stop.match(/-\s*([\d.]+)px\)$/)?.[1])-belowViewport);
    // CSS extends the first stop's color back to the origin if its position is
    // positive, so transparent 12px also means zero alpha at 0px.
    const firstPosition=stops[0]?.match(/\s(-?[\d.]+)(?:px|%)?$/);
    return {scroll:s.scrollTop,overlay:{content:pseudo.content,opacity:pseudo.opacity,background:pseudo.backgroundColor},noOverlay:pseudo.content==="none"||+pseudo.opacity===0||transparent(pseudo.backgroundColor),mask,stops,firstOpaque,topStops,bottomStops,alphas:stops.map(alpha),startsTransparent:!!stops[0]&&alpha(stops[0])===0&&!!firstPosition&&Number(firstPosition[1])>=0};
  });
  rc(9,vp.width+" continuous scroll fade without overlay",state.scroll>=149&&state.noOverlay&&state.startsTransparent&&state.firstOpaque>=(target==="app"?1:3),state);
  if(target==="app")rc(9,vp.width+" original bottom fade mirrored at top",state.alphas.join() === "0,1,1,0"&&state.topStops[1]-state.topStops[0]===100&&state.bottomStops.every((stop,i)=>Math.abs(stop-state.topStops[i])<.5),state);
});
for(const vp of [laptop,ipad,mini,phone])await r2(10,vp.width+" miss annotation",vp,{},async p=>{
  await p.click("#rehearse");
  await p.waitForFunction(()=>!!document.querySelector("#col .w.miss .heard"),null,{timeout:7000});
  // Wait for the actual annotation's entry animation, not the whole take.
  await p.waitForFunction(()=>{const e=document.querySelector("#col .w.miss .heard");return e&&e.getAnimations().every(a=>a.playState!=="running"&&a.playState!=="pending");},null,{timeout:3000});
  const state=await p.evaluate(()=>{
    const e=document.querySelector("#col .w.miss .heard"),word=e.closest(".w"),r=e.getBoundingClientRect(),wr=word.getBoundingClientRect();
    const walker=document.createTreeWalker(document.querySelector("#col"),NodeFilter.SHOW_TEXT);
    const prior=[];let n;
    while(n=walker.nextNode()){
      if(!n.textContent.trim()||word.contains(n))continue;
      const range=document.createRange();range.selectNodeContents(n);
      for(const t of range.getClientRects())if(t.width&&t.height&&t.top<wr.top-2&&t.bottom<=wr.bottom-2)prior.push(t);
    }
    const maxBottom=Math.max(-Infinity,...prior.map(t=>t.bottom));
    const preceding=prior.filter(t=>t.bottom>=maxBottom-3);
    const overlaps=preceding.map(t=>({rect:t.toJSON(),x:Math.min(r.right,t.right)-Math.max(r.left,t.left),y:Math.min(r.bottom,t.bottom)-Math.max(r.top,t.top)})).filter(t=>t.x>0&&t.y>0);
    return {word:word.textContent,heard:e.dataset.heard,font:parseFloat(getComputedStyle(e).fontSize),rect:r.toJSON(),priorLine:preceding.length,overlaps,maxOverlap:Math.max(0,...overlaps.map(x=>x.y))};
  });
  rc(10,vp.width+" heard annotation at least 12px with line clearance",/morning/i.test(state.word)&&state.font>=12&&state.priorLine>0&&state.maxOverlap<=2,state);
});
await r2(11,"320px column margins",smallPhone,{},async p=>{
  const r=await p.locator("#col").boundingBox(),state={left:r.x,right:smallPhone.width-r.x-r.width,panels:await panels(p)};
  rc(11,"both column margins 20–24px",state.panels==="false,false"&&[state.left,state.right].every(x=>x>=19.99&&x<=24.01),state);
});
await r2(12,"section spacing",laptop,{},async p=>{
  const state=await p.evaluate(()=>{
    const blocks=[...document.querySelectorAll("#col h3,#col p")],paragraph=[],section=[];
    for(let i=1;i<blocks.length;i++){
      const prev=blocks[i-1],next=blocks[i];
      if(prev.tagName!=="P")continue;
      // Use line-box edges (the paragraph's last line ends at its block
      // bottom), matching the review's measurement rather than glyph bounds.
      const bottom=prev.getBoundingClientRect().bottom,top=next.getBoundingClientRect().top;
      (next.tagName==="H3"?section:paragraph).push(top-bottom);
    }
    return {paragraph,section,delta:Math.min(...section)-Math.max(...paragraph)};
  });
  rc(12,"section gap exceeds paragraph gap by at least 7px",state.paragraph.length>0&&state.section.length>0&&state.delta>=7,state);
});
// Round 3: keep these independent of the earlier acceptance probes.
const r3 = (n,label,vp,opts,fn) => probe("item "+n,label,vp,opts,fn);
const r3c = (n,label,condition,observed) => check("item "+n,label,condition,observed);
async function pointerMenu(p,selector) {
  const pt=await center(p,selector);
  await p.mouse.move(pt.x,pt.y);await p.mouse.down();
  await p.mouse.up();await settle(p);
  return pt;
}
const menuFocus = p => p.evaluate(()=>{
  const e=document.activeElement;
  return {id:e.id||e.tagName,role:e.getAttribute("role"),text:e.matches('[role^="menuitem"]')?e.textContent.trim():null,menu:e.closest('[role="menu"]')?.id};
});
await r3(1,"More survives desktop-to-phone resize",laptop,{},async p=>{
  const pt=await pointerMenu(p,"#more"),before=await menuState(p,"#more-menu");
  await p.setViewportSize(phone);await settle(p);
  const after=await menuState(p,"#more-menu"),closed=await closedSurface(p,"#more-menu"),focus=await currentFocus(p);
  r3c(1,"resized More fits with 8px inset or dismisses with focus retained",
    pt.hit&&before.shown&&(closed?focus!=="BODY":after.shown&&after.insets.every(x=>x>=7.99)),{pt,before,after,closed,focus});
});
await r3(1,"Account anchor disappears on shortcut",laptop,{},async p=>{
  const pt=await pointerMenu(p,"#account"),before=await menuState(p,"#account-menu");
  await p.keyboard.press(shortcut+"+Backslash");await settle(p);
  const state={pt,before,closed:await closedSurface(p,"#account-menu"),menu:await menuState(p,"#account-menu"),sidebar:await expanded(p,"sidebar"),focus:await currentFocus(p)};
  r3c(1,"closing sidebar dismisses Account and focuses sidebar toggle",pt.hit&&before.shown&&state.sidebar==="false"&&state.closed&&state.focus==="toggle-sidebar",state);
  await p.keyboard.press("Escape");await settle(p);
  const focus=await currentFocus(p);
  r3c(1,"Escape after sidebar shortcut retains focus",pt.hit&&before.shown&&state.sidebar==="false"&&focus!=="BODY",{beforeEscape:state,focus});
});
for(const [anchor,menu,key,expected] of [
  ["#more","#more-menu","ArrowUp","Script options"],
  ["#more","#more-menu","ArrowDown","Drill a part"],
  ["#account","#account-menu","ArrowUp","Settings"]  // the last item: Settings ends the account menu (the scheme lives in Settings)
])await r3(2,anchor+" pointer open "+key,laptop,{},async p=>{
  const pt=await pointerMenu(p,anchor),opened=await menuState(p,menu),before=await menuFocus(p);
  await p.keyboard.press(key);
  const after=await menuFocus(p);
  r3c(2,anchor+" "+key+" focuses "+expected,pt.hit&&opened.shown&&/^menuitem/.test(after.role)&&after.menu===menu.slice(1)&&after.text===expected,{pt,opened,before,after});
});
await r3(2,"mouse slide onto More",laptop,{},async p=>{
  const start=await center(p,"#toggle-sidebar"),end=await center(p,"#more");
  await p.mouse.move(start.x,start.y);await p.mouse.down();
  try{await p.mouse.move(end.x,end.y,{steps:8});}finally{await p.mouse.up();}
  await settle(p);
  const opened=await menuState(p,"#more-menu"),before=await menuFocus(p);
  r3c(2,"slide opens More with container focus",start.hit&&end.hit&&opened.shown&&before.id==="more-menu"&&before.role==="menu",{start,end,opened,before});
  await p.keyboard.press("ArrowDown");
  const after=await menuFocus(p);
  r3c(2,"ArrowDown after slide selects Drill a part",opened.shown&&after.role==="menuitem"&&after.menu==="more-menu"&&after.text==="Drill a part",{before,after});
});
// Arm the sampler before real input so the first painted transition frame is observed.
async function r3StripTransition(p){
  await p.evaluate(()=>{
    window.r3StripResult=new Promise(resolve=>{
      const button=document.querySelector("#rehearse"),strip=document.querySelector("#listening"),bar=document.querySelector("#toolbar");
      let start,frames=0,visible=0,vertical=0,worst=null,worstOverlap=0,maxFrameGap=0,last=0;
      const modes=new Set();
      const timeout=setTimeout(()=>finish(false),2500);
      function finish(triggered){
        clearTimeout(timeout);
        document.removeEventListener("pointerdown",begin,true);
        document.removeEventListener("touchstart",begin,true);
        resolve({triggered,frames,visible,vertical,worst,worstOverlap,maxFrameGap,modes:[...modes],elapsed:start===undefined?0:performance.now()-start});
      }
      function sample(now){
        const elapsed=now-start;
        if(frames)maxFrameGap=Math.max(maxFrameGap,elapsed-last);
        last=elapsed;frames++;
        modes.add(document.querySelector("#app").dataset.mode||"idle");
        const s=getComputedStyle(strip),a=strip.getBoundingClientRect(),b=bar.getBoundingClientRect();
        if(!strip.hidden&&s.display!=="none"&&s.visibility!=="hidden"&&+s.opacity>.02){
          visible++;
          if(a.bottom>b.top&&a.top<b.bottom){
            vertical++;
            const gap=Math.max(a.left-b.right,b.left-a.right);
            const overlap=Math.max(0,-gap);
            if(!worst||gap<worst.gap)worst={ms:elapsed,gap,opacity:+s.opacity,strip:a.toJSON(),toolbar:b.toJSON()};
            worstOverlap=Math.max(worstOverlap,overlap);
          }
        }
        if(elapsed>=900)finish(true);else requestAnimationFrame(sample);
      }
      function begin(e){
        if(start!==undefined||!e.isTrusted||!button.contains(e.target))return;
        start=performance.now();
        sample(start);
      }
      document.addEventListener("pointerdown",begin,true);
      document.addEventListener("touchstart",begin,true);
    });
  });
  await p.tap("#rehearse");
  return p.evaluate(()=>window.r3StripResult);
}
for(const vp of [smallPhone,phone])await r3(3,vp.width+" listening strip transition",vp,{touch:true},async p=>{
  const entry=await r3StripTransition(p);await settle(p);
  const started=await running(p),entered=shown(await surface(p,"#listening"));
  r3c(3,vp.width+" entry worst overlap "+entry.worstOverlap.toFixed(2)+"px",entry.triggered&&entry.elapsed>=900&&entry.frames>=8&&entry.visible>0&&entry.modes.includes("rehearse")&&started&&entered&&entry.worstOverlap===0,{...entry,started,entered});
  if(!started){r3c(3,vp.width+" Stop transition",false,{reason:"rehearsal did not start",entry});return;}
  const exit=await r3StripTransition(p);await settle(p);
  const stopped=!(await running(p)),hidden=await closedSurface(p,"#listening");
  r3c(3,vp.width+" exit worst overlap "+exit.worstOverlap.toFixed(2)+"px",exit.triggered&&exit.elapsed>=900&&exit.frames>=8&&exit.visible>0&&exit.modes.includes("idle")&&stopped&&hidden&&exit.worstOverlap===0,{...exit,stopped,hidden});
});
// Read actual text ranges, ignoring annotation/underline elements. Per-node ranges
// work for both ordinary text and the rehearsal's letter/word spans.
const r3AnnotationGeometry=()=>{
  const ps=document.querySelectorAll("#col p");
  function rects(root){
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),out=[];
    let node;
    while(node=walker.nextNode()){
      if(!node.textContent.trim()||node.parentElement.closest(".heard,.ul"))continue;
      const range=document.createRange();range.selectNodeContents(node);
      for(const r of range.getClientRects())if(r.width&&r.height)out.push(r.toJSON());
    }
    return out;
  }
  const second=rects(ps[1]),tops=[...new Set(second.map(r=>r.top))].sort((a,b)=>a-b);
  const lines=tops.filter((y,i)=>i===0||y-tops[i-1]>2);
  const leading=lines.length>=2?lines[1]-lines[0]:null;
  const tag=ps[0].querySelector(".w.miss .heard");
  if(!tag)return {leading,lines};
  const word=tag.closest(".w"),wr=rects(word);
  const wordTop=Math.min(...wr.map(r=>r.top));
  const above=rects(ps[0]).filter(r=>r.top<wordTop-2&&r.bottom<=wordTop+2);
  const priorTop=Math.max(-Infinity,...above.map(r=>r.top));
  const prior=above.filter(r=>r.top>=priorTop-2);
  const a=tag.getBoundingClientRect(),overlaps=prior.map(r=>({
    rect:r,x:Math.min(a.right,r.right)-Math.max(a.left,r.left),y:Math.min(a.bottom,r.bottom)-Math.max(a.top,r.top)
  })).filter(r=>r.x>0&&r.y>0);
  return {leading,lines,word:word.textContent,spoken:word.dataset.spoken,heard:tag.dataset.heard,wordTop,wordRects:wr.length,priorLine:prior.length,annotation:a.toJSON(),overlaps,worstOverlap:Math.max(0,...overlaps.map(r=>r.y))};
};
for(const vp of [laptop,ipad,phone])await r3(4,vp.width+" second-line miss annotation",vp,{},async p=>{
  await p.locator("#col p").first().evaluate(e=>e.textContent="Thank you all for coming here today, everyone. Good morning, judges. Today I want to tell you about a problem every student has, but nobody talks about.");
  await settle(p);
  const before=await p.evaluate(r3AnnotationGeometry);
  await p.evaluate(()=>window.lookDemo.rehearse());
  await p.waitForFunction(()=>!!document.querySelector("#col .w.miss .heard"),null,{timeout:16000});
  // The missed word itself also animates. Wait for its impact and tag to settle.
  await p.waitForFunction(()=>{
    const tag=document.querySelector("#col .w.miss .heard");
    return tag&&tag.closest(".w").getAnimations({subtree:true}).every(a=>!["running","pending"].includes(a.playState));
  },null,{timeout:3000});
  const after=await p.evaluate(r3AnnotationGeometry);
  const correct=/^morning$/i.test(after.spoken)&&after.heard==="you said afternoon"&&after.wordRects>0;
  if(correct&&!after.priorLine){skip("item 4",vp.width+"px: morning is on its paragraph's first line");return;}
  r3c(4,vp.width+" annotation clears preceding text",correct&&after.priorLine>0&&after.worstOverlap<=1,{before,after});
  r3c(4,vp.width+" second paragraph leading unchanged",correct&&before.leading!==null&&after.leading!==null&&Math.abs(after.leading-before.leading)<=.5,{before,after});
});
if(engine==="chromium")for(const [dx,dy] of [[0,21.5],[0,-21.5],[21.5,0],[-21.5,0]])await r3(5,"Close Coach touch offset "+dx+","+dy,phone,{touch:true},async p=>{
  await layout(p,"coach");
  const opened=await expanded(p,"coach")==="true";
  const pt=await p.locator("#close-coach").evaluate((e,{dx,dy})=>{
    const r=e.getBoundingClientRect(),x=r.x+r.width/2+dx,y=r.y+r.height/2+dy,hit=document.elementFromPoint(x,y);
    return {x,y,rect:r.toJSON(),hit:hit?.closest("button")?.id||hit?.tagName};
  },{dx,dy});
  await p.evaluate(()=>{
    window.r3Touch=[];
    for(const type of ["touchstart","touchend","touchcancel","click"])document.addEventListener(type,e=>{
      window.r3Touch.push({type,trusted:e.isTrusted,target:e.target.closest?.("button")?.id||e.target.tagName,x:e.changedTouches?.[0]?.clientX??e.clientX,y:e.changedTouches?.[0]?.clientY??e.clientY});
    },true);
  });
  const cdp=await p.context().newCDPSession(p);
  try{
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:pt.x,y:pt.y}]});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await settle(p);
    const state={opened,pt,expanded:await expanded(p,"coach"),events:await p.evaluate(()=>window.r3Touch)};
    r3c(5,"touch at "+dx+","+dy+" closes Coach",opened&&state.expanded==="false"&&state.events.some(e=>e.type==="touchstart"&&e.trusted)&&state.events.some(e=>e.type==="touchend"&&e.trusted)&&!state.events.some(e=>e.type==="touchcancel"),state);
  }finally{await cdp.detach();}
});else skip("item 5","Chromium CDP touch dispatch only");

// Round 4: focus comes back to a menu's button after Blackout is opened from the open menu; menus grow from their button.
const r4 = (n,label,vp,opts,fn) => probe("item "+n,label,vp,opts,fn);
const r4c = (n,label,condition,observed) => check("item "+n,label,condition,observed);
for(const [vp,button] of [[laptop,"#more"],[phone,"#more"],[laptop,"#account"]])for(const how of ["pointer","keyboard"])
  await r4(1,vp.width+" B with "+button+" menu open ("+how+") then exit",vp,{},async p=>{
    if(how==="pointer")await pointerMenu(p,button);
    else{await p.focus(button);await p.keyboard.press("Enter");await settle(p);}
    const opened=await p.locator(button).getAttribute("aria-expanded")==="true";
    await p.keyboard.press("b");
    await p.waitForSelector(".bo-scene",{timeout:4000});
    await wait(p,800);
    await p.keyboard.press("Escape");
    await p.waitForFunction(()=>!document.querySelector(".bo-scene"),null,{timeout:4000});
    await settle(p);
    // A take that heard words fades back up onto its report (focus on its Close); closing it hands focus back.
    const report=await p.evaluate(()=>{const s=document.querySelector(".report-sheet");return !!s&&!s.hidden&&!s.inert&&document.activeElement?.getAttribute("aria-label")==="Close report";});
    if(report){await p.keyboard.press("Escape");await settle(p);}
    const focus=await p.evaluate(()=>({id:document.activeElement.id||document.activeElement.tagName,inert:!!document.activeElement.closest("[inert]")}));
    r4c(1,vp.width+" "+button+" ("+how+") focus returns to the menu's button",opened&&focus.id===button.slice(1)&&!focus.inert,{opened,report,focus});
  });
for(const [vp,button,menu] of [[laptop,"#more","#more-menu"],[phone,"#more","#more-menu"],[laptop,"#account","#account-menu"]])
  await r4(2,vp.width+" "+menu+" grows from its button",vp,{},async p=>{
    await pointerMenu(p,button);
    const g=await p.evaluate(({button,menu})=>{
      const m=document.querySelector(menu),a=document.querySelector(button).getBoundingClientRect(),r=m.getBoundingClientRect();
      const origin=parseFloat(getComputedStyle(m).transformOrigin),expected=Math.max(0,Math.min(r.width,a.left+a.width/2-r.left));
      return {origin,expected,width:r.width,hidden:m.hidden};
    },{button,menu});
    r4c(2,vp.width+" "+menu+" transform origin under the button's centre",!g.hidden&&Math.abs(g.origin-g.expected)<=2,g);
  });

await probe("calibration","controlled positive and negative fixtures",laptop,{},async p=>{
  // Only this ephemeral page is changed. The same semantic and hit-test helpers
  // used by application probes must distinguish whole words, split letters and covered targets.
  await p.setContent('<div id="col"><p>Good morning, judges.</p></div><button id="target" style="position:absolute;left:100px;top:100px;width:44px;height:44px">X</button><div id="live" role="status"></div><div id="hidden" inert><div role="status" id="bad"></div></div>');
  const good=semanticParagraphs(await p.locator("#col").ariaSnapshot());
  await p.locator("#col p").evaluate(e=>e.innerHTML="<span>G</span> <span>o</span> <span>o</span> <span>d</span> morning, judges.");
  const bad=semanticParagraphs(await p.locator("#col").ariaSnapshot());
  check("calibration","semantic probe accepts whole words and rejects split letters",sameParagraphs(["Good morning, judges."],good)&&!sameParagraphs(["Good morning, judges."],bad),{good,bad});
  const positive=await touchTargets(p,["#target"]);
  await p.locator("#target").evaluate(e=>e.style.width="30px");
  const negative=await touchTargets(p,["#target"]);
  check("calibration","hit-test accepts 44px target and rejects undersized target",positive[0].hits.every(h=>h.ok)&&negative[0].hits.some(h=>!h.ok),{positive,negative});
  await p.evaluate(liveInit);
  await p.evaluate(()=>{document.querySelector("#live").textContent="Actual reply";document.querySelector("#bad").textContent="Hidden reply";});
  const entries=await p.evaluate(()=>window.walkAnnouncements);
  check("calibration","live observer accepts visible changed status and excludes inert reply",entries.some(e=>e.text==="Actual reply"&&e.polite)&&!entries.some(e=>e.text==="Hidden reply"),entries);
});
await probe("idle","callback counter calibration",laptop,{},async p=>{
  await wait(p,1000); // let the app's first frames settle, so only this probe's own callbacks run
  const result=await p.evaluate(async()=>{
    const start=window.walkRAF;
    let executed=0;
    const canceled=requestAnimationFrame(()=>executed+=100);
    cancelAnimationFrame(canceled);
    await new Promise(resolve=>requestAnimationFrame(()=>{executed++;resolve();}));
    const delta=window.walkRAF-start;
    return {delta,executed};
  });
  check("idle","counter counts executed callback, excludes canceled callback",result.executed===1&&result.delta===1,result);
});
await probe("dialog","never opens without its panel, even when Motion can't load",laptop,{},async p => {
  if (target !== "app") return skip("dialog", "the components gallery is the app's");
  await p.route(/motionParts/, route => route.fulfill({ status: 200, contentType: "text/javascript", body: "throw new Error('walk: Motion withheld')" }));
  await p.goto(targetURL(base, target, "scheme=light", "components"));
  await p.getByRole("button", { name: "Open dialog", exact: true }).first().click();
  const seen = await p.evaluate(() => new Promise(done => { const frames = []; const look = () => {
    const d = document.querySelector("dialog.dgn-dialog[open]"); frames.push(d ? !!d.querySelector(".dgn-dialog-panel h2") : null);
    frames.length < 30 ? requestAnimationFrame(look) : done(frames); }; look(); }));
  check("dialog","no frame shows the backdrop without the panel",!seen.includes(false),{seen});
  check("dialog","it opens with a still panel",seen.at(-1)===true,{seen});
});
await probe("idle","no idle animation callbacks",laptop,{},async p => {
  await wait(p,1000);
  const start = await p.evaluate(()=>window.walkRAF);
  await wait(p,2000);
  const count = await p.evaluate(()=>window.walkRAF)-start;
  check("idle","no requestAnimationFrame callbacks over 2s",count===0,{count});
});

} finally {
  // Each probe closes its own page; the outer finally owns the browser.
}
if(probeErrors)console.log("Probe execution errors: "+probeErrors);
console.log(`${passes} ok, ${fails} fail, ${skips} skip`);
process.exitCode = fails ? 1 : 0;
} finally { await b.close(); }
});
} catch (error) {
  console.error(error);
  console.log("0 ok, 1 fail, 0 skip");
  process.exitCode = 1;
}
