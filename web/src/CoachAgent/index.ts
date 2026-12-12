// CoachAgent: cloud providers and their router, the tool-using coach, and the question-and-answer judge.
// Providers talk to their APIs through an injected fetch and byte streams; cancellation is an AbortSignal.
// LenientJSON.ts and TextRules.ts hold the JSON parsing and text matching the coach's tools need.
// JudgeTypes.ts holds the judge's data types, apart so the app's first page doesn't load the judge.
export { ClaudeProvider } from "./ClaudeProvider.ts";
export { RetryPolicy } from "./CloudTransport.ts";
export { CoachAgent, CoachContext, type AgentEvent } from "./CoachAgent.ts";
export { CoachPrompt } from "./CoachPrompt.ts";
export { CoachToolError, InMemoryCoachToolbox, TakeSummary, type CoachToolbox } from "./CoachToolbox.ts";
export { CoachTools } from "./CoachTools.ts";
export { GeminiProvider } from "./GeminiProvider.ts";
export { JSONValue } from "./JSONValue.ts";
export { Judge } from "./Judge.ts";
export { JudgeAnswer, JudgeDifficulty, JudgeExchange, JudgeFeedback, JudgeFeedbackCoverage, JudgeQuestion } from "./JudgeTypes.ts";
export { OpenRouterProvider } from "./OpenRouterProvider.ts";
export { ProviderError, ToolSpec, type LanguageModelProvider, type ProviderAvailability, type ProviderErrorReason, type ProviderEvent, type ToolExecutor } from "./Provider.ts";
export { ProviderRouter, type ProviderRouterOptions, type RouterEvent } from "./ProviderRouter.ts";
export { ChatMessage, ChatPart, ChatRole, ProviderID, ScriptEditProposal, ScriptEditProposalStatus, type SecretStore } from "./Types.ts";
