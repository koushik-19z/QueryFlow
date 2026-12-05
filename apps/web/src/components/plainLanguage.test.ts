import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import { describeError, plainLanguage, productVoice } from "./Feedback";

const FORBIDDEN = /\bAI\b|\bLLM\b|\bmodels?\b|Gemini|Google|GPT|\bprompts?\b|hallucinat/i;

describe("plainLanguage", () => {
  it("removes technology words from server messages", () => {
    const samples = [
      "No AI model is configured on the server. Ask an administrator to set MODEL_API_KEY.",
      "The AI model did not answer within 30 seconds. Try again, or shorten the request.",
      "Gemini 2.5 Flash returned an invalid response.",
      "The model refused the prompt.",
      "GEMINI_API_KEY is missing",
      "LLM output could not be parsed (possible hallucination).",
    ];
    for (const sample of samples) {
      const out = plainLanguage(sample);
      expect(out, sample).not.toMatch(FORBIDDEN);
    }
    expect(plainLanguage("No AI model is configured on the server.")).toBe("No query assistant is configured on the server.");
  });

  it("leaves ordinary text alone", () => {
    expect(plainLanguage("Column student_model_id does not exist.")).toBe("Column student_model_id does not exist.");
    expect(plainLanguage("Your session expired. Sign in again.")).toBe("Your session expired. Sign in again.");
  });
});

describe("productVoice", () => {
  it("removes the first-person assistant persona", () => {
    expect(productVoice("I am a database assistant and can only help you query the tables provided.")).toBe("QueryFlow can only help you query the tables provided.");
    expect(productVoice("To show the top students, I need to know whether you mean CGPA.")).toBe("To show the top students, we need to know whether you mean CGPA.");
    expect(productVoice("I cannot fulfill this request.")).toBe("We cannot fulfill this request.");
    expect(productVoice("Lists the 5 students with the highest CGPA.")).toBe("Lists the 5 students with the highest CGPA.");
  });
});

describe("describeError", () => {
  it("rewrites form-check errors in plain words without repeating them", () => {
    const info = describeError(
      new ApiError(422, "VALIDATION_ERROR", "Invalid request: prompt: String should have at most 2000 characters", {
        fields: [{ loc: ["body", "prompt"], message: "String should have at most 2000 characters" }],
      }),
    );
    expect(info.message).not.toMatch(/String should/);
    expect(info.lines).toEqual(["Your question is too long (2,000 characters max)."]);
  });

  it("shows time limits in seconds and states in words", () => {
    const info = describeError(new ApiError(409, "INVALID_STATE", "Not now.", { timeout_ms: 30000, allowed: ["pending_review"], rolled_back: true }));
    expect(info.lines.join(" ")).not.toMatch(/ms\b|pending_review|transaction/);
  });

  it("uses friendly wording for question-answering failures", () => {
    const info = describeError(new ApiError(503, "MODEL_NOT_CONFIGURED", "No AI model is configured. Set MODEL_API_KEY.", { provider: "gemini" }));
    expect(info.title).not.toMatch(FORBIDDEN);
    expect(info.message).not.toMatch(FORBIDDEN);
    expect(info.lines.join(" ")).not.toMatch(FORBIDDEN);
  });
});
