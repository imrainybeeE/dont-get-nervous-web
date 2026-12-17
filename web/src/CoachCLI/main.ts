// Developer tool for testing the engine without the app, in Node.
// Node has no speech recogniser, so this replays transcript events from a JSON file
// or reads typed answers.
//   coach track   <script.txt> <events.json> [--lang en|zh|ms] [--meaning] [--heard]
//   coach dictate <events.json> --lang en|zh|ms
//   coach judge   <script.txt> [--difficulty gentle|standard|tough] [--questions 3] [--lang ...]
//     (keys from OPENROUTER_API_KEY, then ANTHROPIC_API_KEY and GEMINI_API_KEY as backups; OPENROUTER_MODEL picks a model)
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  ClaudeProvider,
  GeminiProvider,
  Judge,
  JudgeDifficulty,
  OpenRouterProvider,
  ProviderError,
  ProviderRouter,
  JudgeExchange,
  type JudgeAnswer,
  type ProviderID,
} from "../CoachAgent/index.ts";
import { ScriptImporter } from "../ScriptImport/index.ts";
import { HanReading, Script, ScriptDocument, ScriptLanguage, type ScriptLanguage as Language } from "../ScriptModel/index.ts";
import {
  FillerWords,
  ScriptTrackers,
  TokenStatus,
  type HeardWord,
  type TrackingSnapshot,
  type TranscriptEvent,
} from "../ScriptTracking/index.ts";
import { graphemes, isIdeographic, isLetter } from "../Support/Text.ts";

interface Options {
  command: string;
  positional: string[];
  language?: Language | undefined;
  meaning: boolean;
  showHeard: boolean;
  difficulty: JudgeDifficulty;
  questions: number;
}

function parseOptions(argv: string[]): Options {
  const options: Options = { command: argv[0] ?? "", positional: [], meaning: false, showHeard: false, difficulty: "standard", questions: 3 };
  for (let i = 1; i < argv.length; i++) {
    const argument = argv[i] as string;
    const next = (): string | undefined => argv[++i];
    switch (argument) {
      case "--lang": {
        const value = next();
        options.language = ScriptLanguage.allCases.find((l) => l === value);
        break;
      }
      case "--meaning":
        options.meaning = true;
        break;
      case "--heard":
        options.showHeard = true;
        break;
      case "--difficulty": {
        const value = next();
        options.difficulty = JudgeDifficulty.allCases.find((d) => d === value) ?? "standard";
        break;
      }
      case "--questions": {
        const value = Number.parseInt(next() ?? "", 10);
        options.questions = Number.isFinite(value) ? Math.max(value, 1) : 3;
        break;
      }
      default:
        options.positional.push(argument);
    }
  }
  return options;
}

const Style = {
  reset: "\u{1B}[0m",
  green: "\u{1B}[32m",
  cyan: "\u{1B}[36m",
  grey: "\u{1B}[90m",
  red: "\u{1B}[31m",
  strike: "\u{1B}[9m",
  inverse: "\u{1B}[7m",
  bold: "\u{1B}[1m",
};

function fail(message: string): never {
  process.stderr.write(message + "\n");
  process.exit(1);
}

function guessLanguage(text: string): Language {
  if ([...text].some((scalar) => isIdeographic(scalar))) return "zh";
  const words = new Set<string>();
  let word = "";
  for (const ch of graphemes(text.toLowerCase())) {
    if (isLetter(ch)) {
      word += ch;
    } else if (word !== "") {
      words.add(word);
      word = "";
    }
  }
  if (word !== "") words.add(word);
  return ["yang", "dan", "saya", "ialah", "adalah", "tidak", "untuk"].some((w) => words.has(w)) ? "ms" : "en";
}

function render(document: ScriptDocument, snapshot: TrackingSnapshot): string {
  let out = "";
  for (const paragraph of document.paragraphs) {
    let position = paragraph.utf16Range.lowerBound;
    for (let index = paragraph.tokenRange.lowerBound; index < paragraph.tokenRange.upperBound; index++) {
      const token = document.tokens[index];
      const status = snapshot.statuses[index];
      if (!token || !status) continue;
      out += document.text({ lowerBound: position, upperBound: token.utf16Range.lowerBound });
      switch (status.kind) {
        case "correct": out += Style.green + token.text; break;
        case "approximate": out += Style.cyan + token.text; break;
        case "unclear": out += Style.grey + token.text; break;
        case "substituted": out += `${Style.red}${token.text}${Style.grey}[${status.heard}]`; break;
        case "skipped": out += Style.red + Style.strike + token.text; break;
        case "pending": out += token.text; break;
      }
      out += Style.reset;
      position = token.utf16Range.upperBound;
    }
    out += document.text({ lowerBound: position, upperBound: paragraph.utf16Range.upperBound }) + "\n\n";
  }
  return out;
}

function summary(snapshot: TrackingSnapshot): string {
  const statuses = snapshot.committedStatuses;
  const count = (test: (s: TokenStatus) => boolean): number => statuses.filter(test).length;
  const fillers = snapshot.extraWords.filter((e) => e.isFiller).map((e) => e.word.text);
  const extras = snapshot.extraWords.filter((e) => !e.isFiller).map((e) => e.word.text);
  const restarts = snapshot.events.filter((e) => e.kind === "restart").length;
  return [
    `${Style.bold}Result${Style.reset}`,
    `  words: ${statuses.length}   correct ${count((s) => s.kind === "correct")}   close ${count((s) => s.kind === "approximate")}   unclear ${count((s) => s.kind === "unclear")}   wrong ${count((s) => s.kind === "substituted")}   skipped ${count((s) => s.kind === "skipped")}`,
    `  restarts: ${restarts}   fillers: ${fillers.length === 0 ? "none" : fillers.join(", ")}`,
    `  extra words: ${extras.length === 0 ? "none" : extras.join(" ")}`,
  ].join("\n");
}

function loadScript(options: Options): { script: Script; document: ScriptDocument } {
  const path = options.positional[0];
  if (path === undefined) fail("Give a script file.");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    fail(`Can't read ${path}.`);
  }
  const draft = ScriptImporter.fromText(text);
  const script = Script.make({
    title: draft.title ?? basename(path, extname(path)),
    body: draft.body,
    language: options.language ?? guessLanguage(draft.body),
    strictness: options.meaning ? "meaning" : "verbatim",
  });
  return { script, document: new ScriptDocument(script) };
}

/** Transcript events from a JSON file: a list of events, or a recorded fixture's {"events": [...]}. */
function loadEvents(path: string | undefined): TranscriptEvent[] {
  if (path === undefined) fail("Give a transcript events file (JSON).");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    fail(`Can't read ${path} as JSON.`);
  }
  const events = Array.isArray(parsed) ? parsed : (parsed as { events?: unknown }).events;
  if (!Array.isArray(events)) fail(`${path} holds no transcript events.`);
  return events as TranscriptEvent[];
}

function runTrack(options: Options): void {
  const { script, document } = loadScript(options);
  const tracker = ScriptTrackers.make(document, script.strictness);
  for (const event of loadEvents(options.positional[1])) {
    if (options.showHeard && event.kind === "final") {
      console.log("heard: " + event.words.map((w: HeardWord) => `${w.text}(${(w.confidence ?? -1).toFixed(2)})`).join(" "));
    }
    tracker.ingest(event);
  }
  console.log(render(document, tracker.snapshot));
  console.log(summary(tracker.snapshot));
}

function runDictate(options: Options): void {
  const language = options.language ?? "en";
  const heard = loadEvents(options.positional[0]).flatMap((event) => (event.kind === "final" ? event.words : []));
  console.log(ScriptImporter.fromDictation(heard, language).body);
}

async function runJudge(options: Options): Promise<void> {
  const { script, document } = loadScript(options);
  const environment = process.env;
  const secret = (name: string) => (): string | undefined => environment[name] || undefined;
  const judge = new Judge(
    new ProviderRouter([
      OpenRouterProvider.make({ apiKey: secret("OPENROUTER_API_KEY"), model: environment.OPENROUTER_MODEL ?? OpenRouterProvider.freeRouter }),
      ClaudeProvider.make({ apiKey: secret("ANTHROPIC_API_KEY") }),
      GeminiProvider.make({ apiKey: secret("GEMINI_API_KEY") }),
    ]),
  );
  const exchanges: JudgeExchange[] = [];
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const plural = options.questions === 1 ? "" : "s";
  console.log(`${Style.bold}Judge round${Style.reset} · ${options.difficulty} · ${options.questions} question${plural}\n`);

  for (let number = 1; number <= options.questions; number++) {
    let asked: { question: JudgeExchange["question"]; provider: ProviderID | undefined };
    try {
      asked = await judge.ask(script, options.difficulty, exchanges);
    } catch (error) {
      if (error instanceof ProviderError && error.reason.kind === "missingKey") {
        fail("Set OPENROUTER_API_KEY (a free key from openrouter.ai), or ANTHROPIC_API_KEY or GEMINI_API_KEY.");
      }
      fail(`The judge couldn't ask a question: ${error instanceof Error ? error.message : String(error)}`);
    }
    console.log(`${Style.bold}Q${number}.${Style.reset} ${asked.question.text} ${Style.grey}(${asked.provider ?? "?"})${Style.reset}`);

    // Typed instead of spoken: there is no recogniser in Node, so timing and pauses are unknown.
    const typed = (await input.question(`${Style.red}●${Style.reset} Type your answer, then press Return.\n> `)).trim();
    const fillerCount = typed.split(/\s+/u).filter((word) => word !== "" && FillerWords.isFiller(word, script.language)).length;
    const answer: JudgeAnswer = { text: typed, duration: 0, fillerCount, longestPause: undefined };

    const exchange = JudgeExchange.make({ question: asked.question, answer, askedBy: asked.provider });
    try {
      const assessed = await judge.assess(answer, asked.question, script, options.difficulty, exchanges);
      exchange.feedback = assessed.feedback;
      exchange.assessedBy = assessed.provider;
      const feedback = assessed.feedback;
      const colour = feedback.coverage === "strong" ? Style.green : feedback.coverage === "partial" ? Style.cyan : Style.red;
      console.log(`${colour}${feedback.coverage}${Style.reset}`);
      if (feedback.strengths !== "") console.log(`  ✓ ${feedback.strengths}`);
      if (feedback.nextTime !== "") console.log(`  → ${feedback.nextTime}`);
      for (const index of feedback.sentences) console.log(`${Style.grey}  S${index + 1}: ${document.textOfSentence(index)}${Style.reset}`);
    } catch (error) {
      console.log(`${Style.red}No feedback: ${error instanceof Error ? error.message : String(error)}${Style.reset}`);
    }
    exchanges.push(exchange);
    console.log("");
  }
  input.close();
  const count = (coverage: string): number => exchanges.filter((e) => e.feedback?.coverage === coverage).length;
  console.log(`Answers: ${count("strong")} strong, ${count("partial")} partly there, ${count("missing")} missed`);
}

const options = parseOptions(process.argv.slice(2));
// Chinese scripts read characters through this table, which the app loads when it opens.
await HanReading.load();
switch (options.command) {
  case "track":
    runTrack(options);
    break;
  case "dictate":
    runDictate(options);
    break;
  case "judge":
    await runJudge(options);
    break;
  case "live":
  case "say":
    fail(`coach ${options.command} needs a speech recogniser, which the browser has. Rehearse in the web app, or write recognition events to a file and run coach track.`);
    break;
  default:
    console.log(`coach track   <script.txt> <events.json> [--lang en|zh|ms] [--meaning] [--heard]
coach dictate <events.json> --lang en|zh|ms
coach judge   <script.txt> [--difficulty gentle|standard|tough] [--questions 3] [--lang ...]
  Keys: OPENROUTER_API_KEY (free models), with ANTHROPIC_API_KEY and GEMINI_API_KEY as backups.`);
}
