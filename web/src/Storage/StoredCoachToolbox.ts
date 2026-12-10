import {
  CoachToolError, InMemoryCoachToolbox, TakeSummary, type CoachToolbox, type ScriptEditProposal,
} from "../CoachAgent/index.ts";
import { TakeDetail, type TakeMode, type TakeReport } from "../RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../ScriptModel/index.ts";
import { indices } from "../Support/Range.ts";
import { parseUUID, type UUID } from "../Support/UUID.ts";
import type { ChatRepository } from "./ChatRepository.ts";
import type { ScriptRepository } from "./ScriptRepository.ts";
import type { TakeRepository } from "./TakeRepository.ts";

/** The coach's tools for one script, answered from the database. Each call reads the script and its takes afresh
 *  and lets `InMemoryCoachToolbox` do the wording. */
export class StoredCoachToolbox implements CoachToolbox {
  /** How many recent takes the coach sees. Older takes rarely matter to advice and cost time to load. */
  static readonly takeLimit = 50;

  readonly scriptID: UUID;
  /** The chat thread proposals are filed under. */
  readonly threadID: UUID | undefined;
  private readonly scripts: ScriptRepository;
  private readonly takes: TakeRepository;
  private readonly chat: ChatRepository;

  constructor({ scriptID, threadID, scripts, takes, chat }: {
    scriptID: UUID; threadID?: UUID | undefined; scripts: ScriptRepository; takes: TakeRepository; chat: ChatRepository;
  }) {
    this.scriptID = scriptID;
    this.threadID = threadID;
    this.scripts = scripts;
    this.takes = takes;
    this.chat = chat;
  }

  async script(section?: string): Promise<string> {
    return (await this.toolbox()).script(section);
  }

  async searchScript(query: string): Promise<string> {
    return (await this.toolbox()).searchScript(query);
  }

  async rehearsalHistory(limit: number): Promise<string> {
    return (await this.toolbox()).rehearsalHistory(limit);
  }

  async troubleSpots(limit: number): Promise<string> {
    return (await this.toolbox()).troubleSpots(limit);
  }

  async takeDetails(takeID: string): Promise<string> {
    return (await this.toolbox(true, parseUUID(takeID))).takeDetails(takeID);
  }

  async estimateDuration(section?: string): Promise<string> {
    return (await this.toolbox()).estimateDuration(section);
  }

  async proposeScriptEdit(original: string, replacement: string, reason: string): Promise<ScriptEditProposal> {
    const proposal = await (await this.toolbox(false)).proposeScriptEdit(original, replacement, reason);
    await this.chat.save(proposal, this.threadID);
    return proposal;
  }

  async sentenceCount(): Promise<number> {
    return (await this.toolbox(false)).sentenceCount();
  }

  /** `extraTakeID` adds an older take beyond the recent ones, so the coach can still look it up by ID. */
  private async toolbox(withTakes = true, extraTakeID?: UUID): Promise<InMemoryCoachToolbox> {
    const stored = await this.scripts.script(this.scriptID);
    if (!stored || stored.deletedAt !== undefined) throw new CoachToolError("This script has been deleted.");
    const script = stored.script;
    const document = new ScriptDocument(script);
    const loaded = withTakes ? await this.takes.recentDetails(this.scriptID, StoredCoachToolbox.takeLimit) : [];
    if (extraTakeID !== undefined && !loaded.some((take) => take.detail.id === extraTakeID)) {
      const extra = await this.takes.detailAndReport(extraTakeID);
      if (extra && extra.detail.scriptID === this.scriptID) loaded.push(extra);
    }
    return InMemoryCoachToolbox.makeFromScript(script, loaded.map((take) => StoredCoachToolbox.summary(take.detail, take.report, document)));
  }

  /** Sentence, paragraph and word details only make sense for takes of the current text; older takes keep their totals. */
  static summary(original: TakeDetail, report: TakeReport, document: ScriptDocument): TakeSummary {
    const detail = original.revision === document.revision ? TakeDetail.aligned(original, document) : original;
    const summary = TakeSummary.make({
      id: detail.id, date: detail.startedAt, mode: coachName(detail.mode),
      percentFromMemory: report.fromMemory * 100, accuracy: report.accuracy * 100, duration: report.duration,
      pace: report.pace ?? 0, restarts: report.restarts, hints: report.hintsUsed,
    });
    if (detail.revision !== document.revision) return summary;

    for (const paragraph of document.paragraphs) {
      const reached = indices(paragraph.tokenRange).filter((index) => index < detail.statuses.length && detail.statuses[index]!.kind !== "pending");
      if (reached.length === 0) continue;
      const said = reached.filter((index) => isSaid(detail.statuses[index]!.kind)).length;
      summary.paragraphAccuracy[paragraph.index] = said / reached.length * 100;
    }
    summary.troubleSentences = report.troubleSpots.map((spot) => spot.sentence);
    const missed: string[] = [];
    detail.outcomes.forEach((outcome, index) => {
      if (outcome !== "missed" || index >= document.tokens.length) return;
      const word = document.tokens[index]!.text;
      if (!missed.includes(word)) missed.push(word);
    });
    summary.missedWords = missed;
    return summary;
  }
}

/** The coach's name for a take mode. */
export function coachName(mode: TakeMode): string {
  switch (mode.kind) {
    case "fullRun": return "Full run";
    case "drill": return "Drill";
    case "timed": return "Timed run";
  }
}

/** ScriptTracking's `TokenStatus.isSaid`. Storage doesn't depend on ScriptTracking in the module graph; it reaches
 *  the member through RehearsalAnalysis's types. */
function isSaid(kind: string): boolean {
  return kind === "correct" || kind === "approximate" || kind === "unclear";
}
