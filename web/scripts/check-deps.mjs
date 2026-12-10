// Keeps the modules in their declared dependency graph, and makes modules use each other only through their
// index.ts. Support/ holds helpers any module may use.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const graph = {
  ScriptModel: [],
  ScriptTracking: ["ScriptModel"],
  Memorise: ["ScriptModel", "ScriptTracking"],
  RehearsalAnalysis: ["ScriptModel", "ScriptTracking", "Memorise"],
  Rehearsal: ["ScriptModel", "ScriptTracking", "Memorise", "RehearsalAnalysis", "CoachAgent"],
  SpeechIO: ["ScriptModel", "ScriptTracking"],
  ScriptImport: ["ScriptModel", "ScriptTracking"],
  CoachAgent: ["ScriptModel"],
  Storage: ["ScriptModel", "Memorise", "RehearsalAnalysis", "CoachAgent"],
  GoogleSync: ["Storage"],
  CoachCLI: ["ScriptModel", "ScriptTracking", "SpeechIO", "ScriptImport", "CoachAgent", "Rehearsal"],
};
const allowed = new Map(Object.entries(graph).map(([module, dependencies]) => [module, new Set(dependencies)]));

const problems = [];
const src = join(root, "src");
for (const module of readdirSync(src)) {
  if (module !== "Support" && !allowed.has(module)) problems.push(`src/${module}: not in this script's module graph`);
  for (const file of readdirSync(join(src, module), { recursive: true }).filter((f) => f.endsWith(".ts"))) {
    const text = readFileSync(join(src, module, file), "utf8");
    for (const [, path] of text.matchAll(/(?:from|import)\s+"(\.[^"]+)"/g)) {
      const parts = path.split("/");
      if (parts[0] !== "..") continue;
      const target = parts[1];
      const where = `src/${module}/${file} imports ${path}`;
      if (target === "Support") continue;
      if (module === "Support") problems.push(`${where}: Support must not depend on a module`);
      else if (!allowed.get(module)?.has(target)) problems.push(`${where}: ${module} does not depend on ${target}`);
      else if (parts.length !== 3 || parts[2] !== "index.ts") problems.push(`${where}: import another module through its index.ts`);
    }
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("Module dependencies match the module graph.");
