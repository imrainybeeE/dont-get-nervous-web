import { existsSync, mkdirSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../", import.meta.url));
const certDir = join(web, ".certs");
const ips = [...new Set(Object.values(networkInterfaces()).flatMap(list =>
  (list ?? []).filter(address => address.family === "IPv4" && !address.internal).map(address => address.address)
))];
const preview = process.argv.includes("--preview");
const mkcert = spawnSync("mkcert", ["-CAROOT"], { encoding: "utf8" });
let env = { ...process.env };
let scheme = "http";
if (mkcert.status === 0) {
  mkdirSync(certDir, { recursive: true, mode: 0o700 });
  const cert = join(certDir, "lan.pem");
  const key = join(certDir, "lan-key.pem");
  const result = spawnSync("mkcert", ["-cert-file", cert, "-key-file", key, "localhost", "127.0.0.1", "::1", ...ips], { stdio: "inherit" });
  if (result.status !== 0 || !existsSync(cert) || !existsSync(key)) process.exit(1);
  env = { ...env, DGN_TLS_CERT: cert, DGN_TLS_KEY: key };
  scheme = "https";
  console.log("Trust the CA on your device: " + join(mkcert.stdout.trim(), "rootCA.pem"));
} else {
  console.warn("mkcert unavailable. Install with: brew install mkcert; then run mkcert -install. HTTP fallback cannot test mobile microphone or offline installation.");
}
for (const ip of ips) console.log("LAN: " + scheme + "://" + ip + ":5195/");
// The dedicated port permits another developer's Vite instance to coexist.
const args = [...(preview ? ["preview"] : ["--bypass-lock"]), "--config", "app/vite.config.ts", "--host", "0.0.0.0", "--port", "5195", "--strictPort"];
const child = spawn(process.execPath, [join(web, "node_modules/vite/bin/vite.js"), ...args], { cwd: web, env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", error => { console.error(error); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1); });
