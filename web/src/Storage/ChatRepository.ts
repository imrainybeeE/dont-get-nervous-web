import { ChatMessage, ScriptEditProposal, type ScriptEditProposalStatus } from "../CoachAgent/index.ts";
import { comparePreciseDates, encodeDate, encodePreciseDate } from "../Support/JSONCoding.ts";
import { newUUID, type UUID } from "../Support/UUID.ts";
import type { ChatThreadRecord, CoachDatabase, ProposalRecord } from "./Schema.ts";
import { touch } from "./SyncedModel.ts";
import { JSONCoding, StorageError, SyncTime, type ChatThread } from "./Values.ts";

export class ChatRepository {
  readonly database: CoachDatabase;

  constructor(database: CoachDatabase) {
    this.database = database;
  }

  /** The script's chat threads, newest first. */
  async threads(scriptID: UUID): Promise<ChatThread[]> {
    const records = await this.database.withContext(["thread"], "readonly", (context) => context.allWhere("thread", "scriptID", scriptID));
    return records
      .filter((record) => record.deletedAt === undefined)
      .sort((a, b) => comparePreciseDates(b.createdAt, b.createdAtReferenceSeconds, a.createdAt, a.createdAtReferenceSeconds))
      .map(threadValue);
  }

  createThread(scriptID: UUID, title: string): Promise<ChatThread> {
    return this.database.withContext(["thread"], "readwrite", async (context) => {
      const now = SyncTime.now();
      const record: ChatThreadRecord = { id: newUUID(), scriptID, title, createdAt: now, updatedAt: now, needsUpload: true };
      await context.put("thread", record);
      return threadValue(record);
    });
  }

  renameThread(id: UUID, title: string): Promise<ChatThread> {
    return this.database.withContext(["thread"], "readwrite", async (context) => {
      const record = await context.get("thread", id);
      if (!record) throw StorageError.notFound();
      record.title = title;
      touch(record);
      await context.put("thread", record);
      return threadValue(record);
    });
  }

  /** Stores a message. Messages never change once written, so appending the same message again does nothing. */
  append(message: ChatMessage, threadID: UUID): Promise<void> {
    const messageData = JSONCoding.encode(ChatMessage.encode(message));
    const seconds = encodePreciseDate(message.createdAt, message.createdAtReferenceSeconds);
    return this.database.withContext(["message"], "readwrite", async (context) => {
      if (await context.get("message", message.id)) return;
      await context.put("message", {
        id: message.id, threadID, createdAt: message.createdAt,
        ...(seconds === encodeDate(message.createdAt) ? {} : { createdAtReferenceSeconds: seconds }),
        messageData, updatedAt: SyncTime.now(), needsUpload: true,
      });
    });
  }

  /** The thread's messages, oldest first. */
  async messages(threadID: UUID): Promise<ChatMessage[]> {
    const records = await this.database.withContext(["message"], "readonly", (context) => context.allWhere("message", "threadID", threadID));
    return records
      .filter((record) => record.deletedAt === undefined)
      .sort((a, b) => comparePreciseDates(a.createdAt, a.createdAtReferenceSeconds, b.createdAt, b.createdAtReferenceSeconds))
      .map((record) => JSONCoding.decode(ChatMessage.decode, record.messageData));
  }

  /** Records a proposal from the coach. `ScriptRepository.accept` applies one; `setStatus` rejects one. */
  save(proposal: ScriptEditProposal, threadID: UUID | undefined): Promise<void> {
    const proposalData = JSONCoding.encode(ScriptEditProposal.encode(proposal));
    return this.database.withContext(["proposal"], "readwrite", async (context) => {
      if (await context.get("proposal", proposal.id)) return;
      await context.put("proposal", {
        id: proposal.id, scriptID: proposal.scriptID, threadID, proposalData, statusRaw: proposal.status,
        updatedAt: SyncTime.now(), needsUpload: true,
      });
    });
  }

  setStatus(status: ScriptEditProposalStatus, proposalID: UUID): Promise<ScriptEditProposal> {
    return this.database.withContext(["proposal"], "readwrite", async (context) => {
      const record = await context.get("proposal", proposalID);
      if (!record) throw StorageError.notFound();
      const proposal = proposalValue(record);
      proposal.status = status;
      record.proposalData = JSONCoding.encode(ScriptEditProposal.encode(proposal));
      record.statusRaw = status;
      touch(record);
      await context.put("proposal", record);
      return proposal;
    });
  }

  /** Proposals for the script still waiting for the user, oldest first. */
  async pending(scriptID: UUID): Promise<ScriptEditProposal[]> {
    const records = await this.database.withContext(["proposal"], "readonly", (context) => context.allWhere("proposal", "scriptID", scriptID));
    return records
      .filter((record) => record.statusRaw === "pending" && record.deletedAt === undefined)
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .map(proposalValue);
  }
}

/** The thread a record holds. */
function threadValue(record: ChatThreadRecord): ChatThread {
  return { id: record.id, scriptID: record.scriptID, title: record.title, createdAt: record.createdAt, updatedAt: record.updatedAt };
}

/** The stored proposal with the record's status. */
export function proposalValue(record: ProposalRecord): ScriptEditProposal {
  const proposal = JSONCoding.decode(ScriptEditProposal.decode, record.proposalData);
  const status = (["pending", "accepted", "rejected"] as const).find((known) => known === record.statusRaw);
  proposal.status = status ?? proposal.status;
  return proposal;
}
