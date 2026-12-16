import "../backend/services.ts";
import { useMemo, useSyncExternalStore } from "react";
import {
  JudgeExchange, ProviderError, type JudgeDifficulty, type JudgeFeedback, type JudgeQuestion,
  type ProviderErrorReason,
} from "../../../src/CoachAgent/index.ts";
import type { AnswerSession } from "../../../src/Rehearsal/index.ts";
import { ScriptDocument, type Script } from "../../../src/ScriptModel/index.ts";
import { SpeechIOError, type SpeechIOErrorReason } from "../../../src/SpeechIO/index.ts";
import { JudgeSession, StorageError, type StorageErrorReason } from "../../../src/Storage/index.ts";
import type { Backend, SessionSpeechOptions } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { messageForError, type StudentMessage } from "./messages.ts";
import { watchWait, withoutSentenceLabels, type CoachWait } from "./coach.ts";

export type { JudgeDifficulty, JudgeQuestion, JudgeFeedback, JudgeSession };

export type JudgePhase = "idle" | "asking" | "listening" | "assessing" | "feedback";
export type JudgeRoundError =
  | { source: "provider"; kind: ProviderErrorReason["kind"] | "providerFailure"; message: StudentMessage }
  | { source: "storage"; kind: StorageErrorReason["kind"] | "storageFailure"; message: StudentMessage }
  | { source: "speech"; kind: SpeechIOErrorReason["kind"] | "interrupted"; message: StudentMessage };

export interface JudgeSentence {
  /** Zero-based index in the script snapshot used for the round. */
  index: number;
  text: string;
}

export interface JudgeRoundSnapshot {
  readonly phase: JudgePhase;
  readonly question?: JudgeQuestion;
  readonly transcript: string;
  readonly feedback?: JudgeFeedback;
  readonly feedbackSentences: readonly JudgeSentence[];
  /** Includes incomplete/skipped exchanges saved by the repository, newest session first. */
  readonly pastRounds: readonly JudgeSession[];
  readonly loadingHistory: boolean;
  readonly error?: JudgeRoundError;
  readonly historyError?: JudgeRoundError;
  readonly stopping: boolean;
  /** Set while the judge is slow to answer, or has moved to another AI. */
  readonly wait?: CoachWait;
}

export interface JudgeRoundOptions {
  speech?: SessionSpeechOptions;
  /** Otherwise use the current AI settings when starting a round. */
  difficulty?: JudgeDifficulty;
}

type ErrorSource = JudgeRoundError["source"];

function typedError(error: unknown, source: ErrorSource): JudgeRoundError {
  if (error instanceof ProviderError) return { source: "provider", kind: error.reason.kind, message: messageForError(error) };
  if (error instanceof StorageError) return { source: "storage", kind: error.reason.kind, message: messageForError(error) };
  if (error instanceof SpeechIOError) return { source: "speech", kind: error.reason.kind, message: messageForError(error) };
  switch (source) {
    case "speech": return {
      source, kind: "interrupted",
      message: { text: "Listening to your answer was interrupted.", fix: "Check your microphone and try again.", action: "retry" },
    };
    case "storage": return { source, kind: "storageFailure", message: messageForError(error) };
    case "provider": return { source, kind: "providerFailure", message: messageForError(error) };
  }
}

/** The judge's words as the student reads them: sentence labels become the sentences' opening words. */
function shownQuestion(question: JudgeQuestion, document: ScriptDocument | undefined): JudgeQuestion {
  return { ...question, text: withoutSentenceLabels(question.text, document) };
}
function shownFeedback(feedback: JudgeFeedback, document: ScriptDocument | undefined): JudgeFeedback {
  return { ...feedback, strengths: withoutSentenceLabels(feedback.strengths, document), nextTime: withoutSentenceLabels(feedback.nextTime, document) };
}
function shownSessions(sessions: readonly JudgeSession[], document: ScriptDocument | undefined): JudgeSession[] {
  return sessions.map(session => ({ ...session, exchanges: session.exchanges.map(exchange => ({
    ...exchange, question: shownQuestion(exchange.question, document),
    ...(exchange.feedback ? { feedback: shownFeedback(exchange.feedback, document) } : {}),
  })) }));
}

interface Round {
  script: Script;
  session: JudgeSession;
  earlier: JudgeExchange[];
  exchange?: JudgeExchange;
}

/** One round owner per tab. Construction is inert; only actions open audio or call AI. */
export class JudgeRoundStore {
  readonly scriptID: string;
  readonly #backend: Backend;
  readonly #options: JudgeRoundOptions;
  readonly #listeners = new Set<() => void>();
  #state: JudgeRoundSnapshot = {
    phase: "idle", transcript: "", feedbackSentences: [], pastRounds: [], loadingHistory: true, stopping: false,
  };
  #round?: Round;
  #controller?: AbortController;
  #task?: Promise<void>;
  #stopping?: Promise<void>;
  #capture?: AnswerSession;
  #unsubscribeCapture?: () => void;
  #source: ErrorSource = "storage";
  #historyVersion = 0;
  #historyTask?: Promise<void>;
  #skipVersion = 0;

  constructor(backend: Backend, scriptID: string, options: JudgeRoundOptions = {}) {
    this.#backend = backend;
    this.scriptID = scriptID;
    this.#options = { ...options, speech: { ...options.speech } };
  }

  getSnapshot = (): JudgeRoundSnapshot => this.#state;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (this.#listeners.size === 1) void this.refresh();
    return () => {
      this.#listeners.delete(listener);
      // StrictMode replays subscriptions synchronously; only a real unmount cancels.
      queueMicrotask(() => { if (!this.#listeners.size) void this.stop(); });
    };
  };

  #publish(fields: Partial<JudgeRoundSnapshot>): void {
    this.#state = { ...this.#state, ...fields };
    for (const listener of [...this.#listeners]) listener();
  }

  refresh = (): Promise<void> => {
    if (this.#controller || this.#stopping) return Promise.resolve();
    if (this.#historyTask) return this.#historyTask;
    const version = ++this.#historyVersion;
    const task = Promise.resolve().then(async () => {
      try {
        const pastRounds = shownSessions(await this.#backend.judges.sessions(this.scriptID), await this.#document());
        if (version === this.#historyVersion) this.#publish({ pastRounds, historyError: undefined, loadingHistory: false });
      } catch (error) {
        if (version === this.#historyVersion) this.#publish({ historyError: typedError(error, "storage"), loadingHistory: false });
      } finally {
        if (this.#historyTask === task) this.#historyTask = undefined;
      }
    });
    this.#historyTask = task;
    this.#publish({ loadingHistory: true });
    return task;
  };

  async #document(script?: Script): Promise<ScriptDocument | undefined> {
    const current = script ?? (await this.#backend.scripts.script(this.scriptID))?.script;
    return current ? new ScriptDocument(current) : undefined;
  }

  /** Publishes the stored rounds for the student; returns them as stored, for the judge. */
  async #history(signal: AbortSignal, script?: Script): Promise<JudgeSession[]> {
    const pastRounds = await this.#backend.judges.sessions(this.scriptID);
    signal.throwIfAborted();
    this.#publish({ pastRounds: shownSessions(pastRounds, await this.#document(script)), historyError: undefined, loadingHistory: false });
    signal.throwIfAborted();
    return pastRounds;
  }

  async #save(round: Round, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.#source = "storage";
    if (!round.exchange) return;
    round.session = { ...round.session, exchanges: [round.exchange] };
    await this.#backend.judges.save(round.session);
    signal.throwIfAborted();
    await this.#history(signal, round.script);
  }

  async #releaseCapture(): Promise<void> {
    const capture = this.#capture;
    this.#capture = undefined;
    this.#unsubscribeCapture?.();
    this.#unsubscribeCapture = undefined;
    if (capture) await capture.finish();
  }

  #speechFailure(capture: AnswerSession, script: Script): Error {
    // AnswerSession exposes a string, not its original thrown SpeechIOError.
    // Never surface that string: it may contain platform-supplied details.
    return capture.needsSpeechConsent
      ? new SpeechIOError({ kind: "needsConsent", locale: script.localeIdentifier })
      : new Error("Answer capture interrupted.");
  }

  #launch(controller: AbortController, work: () => Promise<void>): Promise<void> {
    const task = Promise.resolve().then(async () => {
      try {
        controller.signal.throwIfAborted();
        await work();
      } catch (error) {
        if (!controller.signal.aborted) {
          const failure = typedError(error, this.#source);
          try { await this.#releaseCapture(); } catch { /* Keep the original error. */ }
          if (!controller.signal.aborted) {
            this.#controller = undefined;
            this.#publish({ phase: "idle", error: failure, loadingHistory: false });
          }
        }
      } finally {
        if (this.#task === task) {
          this.#task = undefined;
          // A stream can end in the microtask between start() returning and this
          // operation settling. Its subscription deliberately ignores busy work.
          const capture = this.#capture;
          const round = this.#round;
          if (this.#controller === controller && !controller.signal.aborted && capture?.phase === "paused"
              && round && this.#state.phase === "listening") {
            this.#source = "speech";
            if (this.#demo && capture.transcript && !capture.errorMessage) void this.finishAnswer();
            else void this.#launch(controller, async () => { throw this.#speechFailure(capture, round.script); });
          }
        }
      }
    });
    this.#task = task;
    return task;
  }

  start = (): Promise<void> => {
    if (this.#task || this.#controller || this.#stopping) return Promise.resolve();
    ++this.#skipVersion;
    this.#round = undefined;
    const controller = new AbortController();
    this.#controller = controller;
    ++this.#historyVersion;
    this.#historyTask = undefined;
    const task = this.#launch(controller, () => this.#continue(controller));
    this.#publish({ phase: "asking", question: undefined, transcript: "", feedback: undefined, feedbackSentences: [], error: undefined });
    return task;
  };

  get #demo(): boolean { return this.#options.speech?.demo ?? this.#backend.demoMode; }

  async #continue(controller: AbortController): Promise<void> {
    const { signal } = controller;
    this.#source = "storage";
    let round = this.#round;
    if (!round) {
      const stored = await this.#backend.scripts.script(this.scriptID);
      signal.throwIfAborted();
      if (!stored || stored.deletedAt !== undefined) throw StorageError.notFound();
      const script = structuredClone(stored.script);
      const settings = await this.#backend.refreshSettings();
      signal.throwIfAborted();
      const history = await this.#history(signal, script);
      const difficulty = this.#options.difficulty ?? settings.ai.judgeDifficulty;
      round = { script, session: JudgeSession.make({ scriptID: script.id, difficulty }), earlier: history.flatMap(item => item.exchanges) };
      this.#round = round;
    }

    if (!round.exchange) {
      this.#source = "provider";
      const wait = watchWait(next => this.#publish({ wait: next }));
      wait.start();
      const { question, provider } = await this.#backend.createJudge().ask(round.script, round.session.difficulty, round.earlier, signal,
        (provider, model) => wait.switched(provider, model)).finally(() => wait.stop());
      signal.throwIfAborted();
      round.exchange = JudgeExchange.make({ question, askedBy: provider });
    }
    await this.#save(round, signal);
    if (round.exchange.answer) {
      await this.#assess(round, controller);
      return;
    }

    // The question is shown, not read aloud (the owner ruled speech synthesis out).
    const question = round.exchange.question;
    this.#publish({ question: shownQuestion(question, new ScriptDocument(round.script)), transcript: "" });
    signal.throwIfAborted();

    this.#source = "speech";
    const capture = this.#backend.createAnswerSession(round.script, this.#answerSpeech(round.script, question));
    this.#capture = capture;
    this.#unsubscribeCapture = capture.subscribe(() => {
      if (signal.aborted || this.#capture !== capture) return;
      if (capture.transcript !== this.#state.transcript) this.#publish({ transcript: capture.transcript });
      if (capture.phase === "paused" && this.#state.phase === "listening" && !this.#task) {
        // A demo answer ends when its replay does: that is the student finishing, not an interruption.
        if (this.#demo && capture.transcript && !capture.errorMessage) void this.finishAnswer();
        else void this.#launch(controller, async () => { throw this.#speechFailure(capture, round.script); });
      }
    });
    this.#publish({ phase: "listening" });
    signal.throwIfAborted();
    await capture.start();
    signal.throwIfAborted();
    if (capture.phase !== "listening" || capture.errorMessage) throw this.#speechFailure(capture, round.script);
  }

  /** Demo answers say the sentences the question is about, so a stage demo gets a fitting answer. */
  #answerSpeech(script: Script, question: JudgeQuestion): SessionSpeechOptions | undefined {
    const speech = this.#options.speech;
    if (!this.#demo) return speech;
    const document = new ScriptDocument(script);
    const ranges = question.sentences.flatMap(index => document.sentences[index] ? [document.sentences[index]!.tokenRange] : []);
    const fallback = document.sentences.slice(0, 2).map(sentence => sentence.tokenRange);
    const chosen = ranges.length ? ranges : fallback;
    if (!chosen.length) return speech;
    const tokenRange = { lowerBound: Math.min(...chosen.map(r => r.lowerBound)), upperBound: Math.max(...chosen.map(r => r.upperBound)) };
    return { ...speech, demoTranscript: { ...speech?.demoTranscript, tokenRange } };
  }

  /** Finish the spoken answer and ask for feedback; stop() cancels instead. */
  finishAnswer = (): Promise<void> => {
    const controller = this.#controller;
    const round = this.#round;
    const capture = this.#capture;
    if (!controller || !round?.exchange || !capture || this.#state.phase !== "listening" || controller.signal.aborted) return Promise.resolve();
    if (this.#task) return this.#task.then(() =>
      this.#controller === controller && this.#capture === capture ? this.finishAnswer() : undefined);
    const task = this.#launch(controller, async () => {
      this.#source = "speech";
      const answer = await capture.finish();
      controller.signal.throwIfAborted();
      await this.#releaseCapture();
      controller.signal.throwIfAborted();
      if (capture.errorMessage) throw this.#speechFailure(capture, round.script);
      if (!round.exchange) return;
      round.exchange = { ...round.exchange, answer };
      this.#publish({ transcript: answer.text });
      await this.#save(round, controller.signal);
      await this.#assess(round, controller);
    });
    this.#publish({ phase: "assessing" });
    return task;
  };

  async #assess(round: Round, controller: AbortController): Promise<void> {
    const { signal } = controller;
    const exchange = round.exchange;
    if (!exchange?.answer) return;
    const document = new ScriptDocument(round.script);
    this.#publish({ phase: "assessing", question: shownQuestion(exchange.question, document), transcript: exchange.answer.text });
    signal.throwIfAborted();
    if (!exchange.feedback) {
      this.#source = "provider";
      const wait = watchWait(next => this.#publish({ wait: next }));
      wait.start();
      const { feedback, provider } = await this.#backend.createJudge().assess(
        exchange.answer, exchange.question, round.script, round.session.difficulty, round.earlier, signal,
        (provider, model) => wait.switched(provider, model),
      ).finally(() => wait.stop());
      signal.throwIfAborted();
      // The Judge validates this exact four-field contract. Never expose raw provider replies.
      round.exchange = { ...exchange, feedback: {
        coverage: feedback.coverage, strengths: feedback.strengths, nextTime: feedback.nextTime, sentences: [...feedback.sentences],
      }, assessedBy: provider };
    }
    await this.#save(round, signal);
    const feedback = round.exchange?.feedback;
    if (!feedback) return;
    const feedbackSentences = feedback.sentences.flatMap(index => index >= 0 && index < document.sentences.length
      ? [{ index, text: document.textOfSentence(index) }] : []);
    this.#controller = undefined;
    this.#publish({ phase: "feedback", feedback: shownFeedback(feedback, document), feedbackSentences, error: undefined });
  }

  retry = (): Promise<void> => {
    if (!this.#state.error || this.#task || this.#controller || this.#stopping) return Promise.resolve();
    const controller = new AbortController();
    this.#controller = controller;
    ++this.#historyVersion;
    this.#historyTask = undefined;
    const task = this.#launch(controller, () => this.#continue(controller));
    this.#publish({ phase: this.#round?.exchange?.answer ? "assessing" : "asking", error: undefined });
    return task;
  };

  /** Cancel AI, speech synthesis and capture. A late microphone connection is
   * stopped by AnswerSession.start(); wait for that cleanup before another round. */
  stop = (): Promise<void> => {
    ++this.#skipVersion;
    return this.#cancel();
  };

  #cancel(): Promise<void> {
    if (this.#stopping) return this.#stopping;
    if (!this.#controller && !this.#task) {
      // A round that already failed has nothing to cancel, but its error would greet the next opening.
      if (this.#state.error) this.#publish({ phase: "idle", question: undefined, transcript: "", feedback: undefined, feedbackSentences: [], error: undefined });
      return Promise.resolve();
    }
    const controller = this.#controller;
    const pending = this.#task;
    const task = Promise.resolve().then(async () => {
      const release = this.#releaseCapture();
      await Promise.allSettled([release, pending]);
      this.#controller = undefined;
      this.#round = undefined;
      this.#stopping = undefined;
      this.#publish({ phase: "idle", question: undefined, transcript: "", feedback: undefined, feedbackSentences: [],
        error: undefined, stopping: false, loadingHistory: false });
      await this.refresh();
    });
    this.#stopping = task;
    controller?.abort();
    this.#publish({ stopping: true });
    return task;
  }

  /** Keep an already saved question in history, but do not assess a skipped answer. */
  skipQuestion = async (): Promise<void> => {
    const version = ++this.#skipVersion;
    await this.#cancel();
    // A close/stop while the old microphone is shutting down cancels this skip.
    if (version === this.#skipVersion) await this.start();
  };
}

export function useJudgeRound(scriptID: string, options?: JudgeRoundOptions) {
  const backend = useBackend();
  // Options describe the tab owner, not a render. Change tab/backend to create a new owner.
  const store = useMemo(() => new JudgeRoundStore(backend, scriptID, options), [backend, scriptID]);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { state, start: store.start, finishAnswer: store.finishAnswer, skipQuestion: store.skipQuestion,
    stop: store.stop, retry: store.retry, refresh: store.refresh };
}
