import { bots } from "../team/bots";
import { db, getConversation, type ConversationRow, type MessageRow } from "./db";
import { codingStore } from "../team/codingOrchestrationState";
import { toTurns, type StoredMessage } from "../client/chatTurns";
import { botConversationTurns } from "../team/botConversationView";

export type ConversationSearchResult = {
  conversationId: string;
  title: string;
  botId: string;
  botName: string;
  updated: number;
  messageId: string | null;
  role: "user" | "assistant" | null;
  match: "title" | "message";
  snippet: string;
};

const registered = new WeakSet<ReturnType<typeof db>>();
const normalize = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();
// SQLite's built-in lower()/NOCASE only fold ASCII. Fold Czech and other Unicode
// text in one deterministic scalar, without creating another persisted index.
const fold = (text: string) => normalize(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const pattern = (text: string) => `%${fold(text).replace(/[\\%_]/g, value => `\\${value}`)}%`;

function excerpt(text: string, query: string) {
  const readable = normalize(text), position = Math.max(0, fold(readable).indexOf(fold(query)));
  const start = Math.max(0, position - 64), room = 238;
  return `${start ? "…" : ""}${readable.slice(start, start + room)}${start + room < readable.length ? "…" : ""}`;
}

/** The same handoff-aware transcript the chat opens, reduced to navigable message anchors. */
function messageViews(conversation: ConversationRow): Map<string, string> {
  try {
    type Row = Pick<MessageRow, "id" | "role" | "content" | "state" | "bot_snapshot" | "tool_calls" | "reasoning" | "detail">;
    // Tool outputs, attachments and reasoning text can be large; visibility only
    // needs public rows, the presence of thinking, and recorded handoff metadata.
    const rows = db().prepare(`SELECT id, role, content, state, bot_snapshot, tool_calls, detail,
      CASE WHEN reasoning='' THEN '' ELSE ' ' END AS reasoning FROM messages
      WHERE conversation_id=? AND role IN ('user','assistant') ORDER BY rowid`).all(conversation.id) as Row[];
    const handoffs = db().prepare(`SELECT tool_call_id, content FROM messages
      WHERE conversation_id=? AND name='handoff_to_bot' AND state='done' ORDER BY rowid`)
      .all(conversation.id) as Pick<MessageRow, "tool_call_id" | "content">[];
    const messages: StoredMessage[] = rows.map(row => {
      const calls: { id: string; function: { name: string } }[] = row.tool_calls ? JSON.parse(row.tool_calls) : [];
      const ids = new Set(calls.map(call => call.id));
      const handoff = handoffs.find(result => ids.has(result.tool_call_id));
      let transfer;
      try { transfer = handoff ? JSON.parse(handoff.content).handoff : undefined; } catch { /* Same tolerant handoff projection as the detail route. */ }
      return { id: row.id, role: row.role, content: row.content, state: row.state,
        bot: row.bot_snapshot ? JSON.parse(row.bot_snapshot) : undefined,
        reasoning: row.reasoning, detail: row.detail,
        handoff: transfer,
        toolCalls: calls.map(call => ({ id: call.id, name: call.function.name })) };
    });
    const turns = toTurns(messages), visible = new Map<string, string>();
    for (const botId of new Set([conversation.bot_id, ...(conversation.handoffBotIds ?? [])])) {
      for (const turn of botConversationTurns(turns, botId, conversation.bot_id)) {
        if (turn.questionMessageId && !visible.has(turn.questionMessageId)) visible.set(turn.questionMessageId, botId);
        for (const part of turn.responses ?? []) {
          if (part.content.trim() && !part.withdrawn && !visible.has(part.id)) visible.set(part.id, botId);
        }
      }
    }
    return visible;
  } catch {
    // A malformed saved transcript cannot be opened by the detail view either.
    return new Map();
  }
}

/** Search exactly the public chat text; observations, reasoning and tool payloads never participate. */
export function searchConversations(input: string, limit = 40): { query: string; results: ConversationSearchResult[]; truncated: boolean } {
  if (input.length > 160 || /[\u0000-\u0008\u000e-\u001f\u007f]/u.test(input)) throw new Error("Use a search phrase of up to 160 characters.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Search returns between 1 and 50 results.");
  const query = normalize(input);
  if (query.length < 2) return { query, results: [], truncated: false };
  const handle = codingStore();
  if (!registered.has(handle)) {
    handle.function("public_chat_search_text", { deterministic: true }, value => typeof value === "string" ? fold(value) : "");
    registered.add(handle);
  }
  type Match = { conversationId: string; title: string; updated: number; messageId: string | null;
    role: "user" | "assistant" | null; match: "title" | "message"; content: string };
  const names = new Map(bots().map(bot => [bot.id, bot.name]));
  const rows = handle.prepare(`WITH visible AS (
    SELECT c.* FROM conversations c WHERE NOT EXISTS (
      SELECT 1 FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE r.conversation_id=c.id
    )
  ), matches AS (
    SELECT c.id AS conversationId, c.title, c.updated, NULL AS messageId, NULL AS role,
      'title' AS match, c.title AS content, 0 AS messageOrder
    FROM visible c WHERE public_chat_search_text(c.title) LIKE ? ESCAPE '\\'
    UNION ALL
    SELECT c.id AS conversationId, c.title, c.updated, m.id AS messageId, m.role,
      'message' AS match, m.content, m.rowid AS messageOrder
    FROM visible c JOIN messages m ON m.conversation_id=c.id
    WHERE m.role IN ('user','assistant') AND m.state<>'rejected'
      AND (m.role='user' OR EXISTS (
        SELECT 1 FROM messages prior WHERE prior.conversation_id=c.id AND prior.role='user' AND prior.rowid<m.rowid
      ))
      AND public_chat_search_text(m.content) LIKE ? ESCAPE '\\'
  ) SELECT * FROM matches ORDER BY updated DESC, conversationId, match DESC, messageOrder DESC`)
    .iterate(pattern(query), pattern(query));
  const results: ConversationSearchResult[] = [];
  // Iterate until enough *visible* hits exist. A SQL LIMIT before projection lets
  // hidden cyclic-handoff rows displace real hits and falsely report truncation.
  // Ordering keeps each chat together, so only one chat's anchors stay in memory.
  let current: ConversationRow | null = null, visible: Map<string, string> | null = null;
  for (const raw of rows) {
    const row = raw as Match;
    // Historical handoff chats may still store the sender as bot_id. Use the same
    // current owner as the conversation detail/sidebar, so opening a hit finds it.
    if (current?.id !== row.conversationId) { current = getConversation(row.conversationId); visible = null; }
    if (!current) continue;
    let botId = current.bot_id;
    if (row.messageId) {
      visible ??= messageViews(current);
      const viewBot = visible.get(row.messageId);
      if (!viewBot) continue;
      botId = viewBot;
    }
    results.push({ conversationId: row.conversationId, title: row.title, botId, botName: names.get(botId) ?? botId,
      updated: row.updated, messageId: row.messageId, role: row.role, match: row.match, snippet: excerpt(row.content, query) });
    if (results.length > limit) break;
  }
  return { query, results: results.slice(0, limit), truncated: results.length > limit };
}
