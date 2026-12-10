// Runs app checks against one review server, in order. Checks that start their own server ignore it; those that expect
// a running dev server (PORT) get this one.
// Usage: node app/scripts/with-port.mjs [chromium|webkit] name...   (names of app/scripts/wire/*.mjs, run from web/)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withApp } from "./review.mjs";
const root = fileURLToPath(new URL("../..", import.meta.url));
const [engine, ...names] = process.argv.slice(2);
// The dev server sets NODE_ENV=development in this process; a check that builds the app must not inherit it.
const startEnv = { ...process.env };
const run = (name, port) => new Promise(resolve => {
  const child = spawn("node", [`app/scripts/wire/${name}.mjs`, engine], { cwd: root, env: { ...startEnv, PORT: port } });
  let out = "";
  child.stdout.on("data", d => out += d); child.stderr.on("data", d => out += d);
  const timer = setTimeout(() => child.kill(), 400000);
  child.on("close", status => { clearTimeout(timer); resolve({ status, out }); });
});
let failed = 0;
await withApp(async base => {
  const port = new URL(base).port;
  for (const name of names) {
    const { status, out } = await run(name, port);
    const lines = out.trim().split("\n");
    if (status) failed++;
    console.log(`== ${name}: exit ${status} | ${lines.at(-1)}`);
    for (const line of (status ? lines.filter(l => /FAIL|Error|exceeded|at .*mjs/.test(l)).slice(0, 10) : lines.filter(l => /^\s*FAIL/.test(l)))) console.log("   " + line.slice(0, 400));
  }
});
process.exitCode = failed ? 1 : 0;
