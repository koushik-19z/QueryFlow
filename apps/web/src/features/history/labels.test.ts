import { describe, expect, it } from "vitest";
import type { AuditEvent } from "@/lib/api/types";
import { eventDetails, eventName, eventSummary } from "./labels";

function event(partial: Partial<AuditEvent>): AuditEvent {
  return {
    id: "e1",
    workspace_id: "w1",
    actor: null,
    event_type: "sql.executed",
    outcome: "success",
    target_type: null,
    target_id: null,
    summary: "",
    metadata: {},
    created_at: "2026-12-05T10:00:00Z",
    ...partial,
  };
}

const AI_WORDS = /\b(AI|LLM|model|Gemini|GPT|prompt|tokens?)\b/i;

describe("activity log labels", () => {
  it("names known events in plain words", () => {
    expect(eventName("sql.executed")).toBe("Query ran");
    expect(eventName("sql.denied")).toBe("Blocked: not allowed");
    expect(eventName("approval.approved")).toBe("Change approved");
    expect(eventName("ai.something_new")).not.toMatch(AI_WORDS);
  });

  it("rewrites question-answering summaries without technology words", () => {
    const created = event({ event_type: "ai.draft.created", summary: "AI drafted a SELECT candidate", metadata: { status: "ready", statement_type: "select" } });
    expect(eventSummary(created)).toBe("Suggested a SELECT query.");
    const explained = event({ event_type: "ai.explain", summary: "AI explained a SELECT statement", metadata: { statement_type: "select" } });
    expect(eventSummary(explained)).not.toMatch(AI_WORDS);
    expect(eventSummary(event({ summary: "the model said hi" }))).not.toMatch(AI_WORDS);
  });

  it("hides internal details from metadata", () => {
    const details = eventDetails(
      event({
        event_type: "ai.draft.created",
        metadata: { provider: "gemini", model: "gemini-2.5-flash", prompt_version: "v3", input_tokens: 10, latency_ms: 900, tables: ["public.students"], mode: "read_only" },
      }),
    );
    const text = details.map((d) => `${d.label} ${d.value}`).join(" ");
    expect(text).not.toMatch(AI_WORDS);
    expect(text).not.toMatch(/gemini|latency/i);
    expect(details).toContainEqual({ label: "Tables", value: "public.students" });
    expect(details).toContainEqual({ label: "Mode", value: "Read-only" });
  });
});
