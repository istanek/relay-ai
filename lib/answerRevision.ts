/** Presentation metadata only: it never changes a review decision or the archived answer. */
export type ReviewCorrection = { source: "jev"; action: "repair" | "gather_evidence" };
export type ReviewRevision = ReviewCorrection & { previousMessageId: string };
export type AnswerDetail = { corrected?: string; reviewCorrection?: ReviewCorrection; reviewRevision?: ReviewRevision };

function correction(value: unknown): value is ReviewCorrection {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return item.source === "jev" && (item.action === "repair" || item.action === "gather_evidence");
}

export function encodeAnswerDetail(detail: AnswerDetail): string {
  return JSON.stringify({ kind: "answer_review", version: 1, ...detail });
}

/** Old prose is only recognized when an actual recorded review belongs to this candidate.
 * Old records cannot prove a correction, so their label conservatively says "Revised". */
export function decodeAnswerDetail(raw: string | undefined, legacyReviewed = false): AnswerDetail {
  const text = raw?.trim();
  if (!text) return {};
  if (text.startsWith("{")) {
    try {
      const value = JSON.parse(text);
      if (value?.kind !== "answer_review" || value.version !== 1) return {};
      return {
        ...(typeof value.corrected === "string" && value.corrected.trim() ? { corrected: value.corrected } : {}),
        ...(correction(value.reviewCorrection) ? { reviewCorrection: value.reviewCorrection } : {}),
        ...(correction(value.reviewRevision) && typeof value.reviewRevision.previousMessageId === "string" && value.reviewRevision.previousMessageId
          ? { reviewRevision: value.reviewRevision as ReviewRevision } : {}),
      };
    } catch { return {}; } // Do not print malformed internal metadata as chat prose.
  }
  const legacy = legacyReviewed && text.endsWith(" The original answer is retained; a complete revised answer is requested.");
  return { corrected: text, ...(legacy ? { reviewCorrection: { source: "jev", action: "gather_evidence" } as ReviewCorrection } : {}) };
}

export const reviewRevisionLabel = (revision: ReviewCorrection) => revision.action === "repair" ? "Correction after Jev review" : "Revised after Jev review";

/**
 * A tool call the model wrote as text instead of calling the tool (Qwen's <tool_call><function=...>, Hermes'
 * <tool_call>{...}), up to its closing tag or the end of the text: nothing ran. Local models write it in a closing turn
 * that offers no tools. A new expression on every call, because a global one keeps its position between uses.
 */
export const textToolCalls = () => /<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g;
/** The text is nothing but tool calls written as text: it says nothing and did nothing. */
export const onlyTextToolCalls = (text: string) => text.includes("<tool_call>") && !text.replace(textToolCalls(), "").trim();
