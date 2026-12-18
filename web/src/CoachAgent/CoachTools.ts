import { compareCanonicalStrings, type JSONObject } from "../Support/JSONCoding.ts";
import { range } from "../Support/Range.ts";
import type { AgentEvent } from "./CoachAgent.ts";
import { abortable } from "./CloudTransport.ts";
import { CoachToolError, type CoachToolbox } from "./CoachToolbox.ts";
import { array, integer, jsonString, object, string, subscript, tryParse, type JSONValue } from "./JSONValue.ts";
import type { ToolExecutor, ToolSpec } from "./Provider.ts";

const schema = (properties: JSONObject, required: string[]): JSONValue => ({ type: "object", properties, required, additionalProperties: false });
const textField = (description: string): JSONValue => ({ type: "string", description });
const integerField = (description: string): JSONValue => ({ type: "integer", minimum: 1, description });

/** The tools the coach can call, and the checks every call passes before it runs. */
export const CoachTools = {
  specs: [
    {
      name: "get_script",
      description: "Read this student's script with numbered paragraphs and sentences (S1). Cite these before advising on content.",
      inputSchema: schema({ section: textField("Section title or number. Leave out to get the whole script.") }, []),
    }, {
      name: "search_script",
      description: "Find words in this script and return matching numbered sentences for evidence.",
      inputSchema: schema({ query: textField("Words to look for.") }, ["query"]),
    }, {
      name: "get_rehearsal_history",
      description: "This script's recent takes: date, mode, memory %, accuracy, duration, pace, restarts, hints and take IDs.",
      inputSchema: schema({ limit: integerField("How many takes to return. Default 10.") }, []),
    }, {
      name: "get_trouble_spots",
      description: "Repeated trouble spots in this script, with sentence numbers and frequency. Use to choose one drill.",
      inputSchema: schema({ limit: integerField("How many sentences to return. Default 5.") }, []),
    }, {
      name: "get_take_details",
      description: "Read one of this script's takes: paragraph accuracy, trouble spots and missed words.",
      inputSchema: schema({ take_id: textField("ID from this script's rehearsal history.") }, ["take_id"]),
    }, {
      name: "estimate_duration",
      description: "Estimate section duration from recent pace, or a labelled typical pace if unmeasured.",
      inputSchema: schema({ section: textField("Section title or number. Leave out for every section.") }, []),
    }, {
      name: "propose_script_edit",
      description: "Propose a small local edit only; never apply it or replace the speech. The student accepts or rejects it.",
      inputSchema: schema({
        original: textField("Exact unique script words, without S numbers."), replacement: textField("Small replacement preserving the student's meaning."),
        reason: textField("Why this local change helps recall or delivery, written to the student as you."),
      }, ["original", "replacement", "reason"]),
    }, {
      name: "suggest_drill",
      description: "Offer one focused drill per turn, grounded in this script or rehearsal evidence.",
      inputSchema: schema({
        start_sentence: integerField("First sentence number (S number)."), end_sentence: integerField("Last sentence number (S number)."),
        reason: textField("What slipped, in a few words written to the student as you (\"You missed the numbers here twice.\"). Your reply gives the advice; don't repeat it here."),
      }, ["start_sentence", "end_sentence", "reason"]),
    },
  ] satisfies ToolSpec[],

  /** Checks arguments against one of the flat object schemas above. */
  problem(argumentsValue: JSONValue, schema: JSONValue): string | undefined {
    const values = object(argumentsValue);
    if (!values) return "Arguments must be a JSON object.";
    const properties = subscript(schema, "properties");
    const keys = Object.keys(values).sort(compareCanonicalStrings);
    for (const key of keys) {
      if (subscript(properties, key) === undefined) return `Unexpected field \`${key}\`.`;
    }
    for (const required of array(subscript(schema, "required")) ?? []) {
      if (typeof required === "string" && !Object.hasOwn(values, required)) return `Missing required field \`${required}\`.`;
    }
    for (const key of keys) {
      const value = values[key];
      const property = subscript(properties, key);
      const type = subscript(property, "type");
      if (type === "string" && string(value) === undefined) return `\`${key}\` must be a string.`;
      if (type === "integer") {
        const number = integer(value);
        if (number === undefined) return `\`${key}\` must be a whole number.`;
        const minimum = integer(subscript(property, "minimum"));
        if (minimum !== undefined && number < minimum) return `\`${key}\` must be at least ${minimum}.`;
      }
    }
    return undefined;
  },
};

/** Runs the coach's tool calls against a toolbox and reports what happens as agent events. */
export const CoachToolRunner = {
  make(toolbox: CoachToolbox, emit: (event: AgentEvent) => void, signal?: AbortSignal): ToolExecutor {
    // Toolbox implementations may be backed by IndexedDB, which cannot always cancel an in-flight read.
    const wait = <T>(work: Promise<T>): Promise<T> => signal ? abortable(work, signal) : work;
    let drillOffered = false;
    const result = (content: string, isError = false) => ({ content, isError });
    async function run(name: string, argumentsJSON: string) {
      const spec = CoachTools.specs.find((spec) => spec.name === name);
      if (!spec) return result(`There is no tool called \`${name}\`.`, true);
      const args = tryParse(argumentsJSON);
      if (args === undefined) return result(jsonString({ INVALID_JSON: argumentsJSON }), true);
      const problem = CoachTools.problem(args, spec.inputSchema);
      if (problem !== undefined) return result(`Invalid arguments for ${name}: ${problem}`, true);
      const text = (key: string) => string(subscript(args, key)) ?? "";
      const limit = (fallback: number) => Math.min(integer(subscript(args, "limit")) ?? fallback, 50);
      const section = string(subscript(args, "section"));
      try {
        switch (name) {
          case "get_script": return result(await wait(toolbox.script(section)));
          case "search_script": return result(await wait(toolbox.searchScript(text("query"))));
          case "get_rehearsal_history": return result(await wait(toolbox.rehearsalHistory(limit(10))));
          case "get_trouble_spots": return result(await wait(toolbox.troubleSpots(limit(5))));
          case "get_take_details": return result(await wait(toolbox.takeDetails(text("take_id"))));
          case "estimate_duration": return result(await wait(toolbox.estimateDuration(section)));
          case "propose_script_edit": {
            const proposal = await wait(toolbox.proposeScriptEdit(text("original"), text("replacement"), text("reason")));
            signal?.throwIfAborted();
            emit({ kind: "proposal", proposal });
            return result("The student now sees this edit and can accept or reject it. Don't repeat it in full.");
          }
          case "suggest_drill": {
            const start = integer(subscript(args, "start_sentence")) ?? 0;
            const end = integer(subscript(args, "end_sentence")) ?? 0;
            const count = await wait(toolbox.sentenceCount());
            signal?.throwIfAborted();
            if (start > end || end > count) return result(`Sentences must run from S1 to S${count}, with start_sentence no later than end_sentence.`, true);
            if (drillOffered) return result("One drill is already offered for this turn. Let the student practise it first.", true);
            drillOffered = true;
            // Support ranges are half-open; a drill range includes its last sentence.
            emit({ kind: "drillSuggested", sentences: range(start - 1, end), reason: text("reason") });
            return result(`The student now sees a “Drill this” button for S${start}–S${end}.`);
          }
          default: return result(`There is no tool called \`${name}\`.`, true);
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof CoachToolError) return result(error.message, true);
        return result(`The tool failed: ${error instanceof Error ? error.message : String(error)}`, true);
      }
    }
    return {
      async execute(name, argumentsJSON) {
        signal?.throwIfAborted();
        emit({ kind: "toolStarted", name });
        const answer = await run(name, argumentsJSON);
        signal?.throwIfAborted();
        emit({ kind: "toolFinished", name, isError: answer.isError });
        return answer;
      },
    };
  },
};
