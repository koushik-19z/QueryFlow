import { afterEach, describe, expect, it, vi } from "vitest";
import { describeError } from "@/components/Feedback";
import { api, ApiError, SERVER_TIMEOUT, SERVER_UNREACHABLE } from "./client";

function respond(status: number, body: string, headers: Record<string, string> = {}) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers })));
}

async function failure(call: () => Promise<unknown>): Promise<ApiError> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("expected the request to fail");
}

const FORBIDDEN_WORDS = /\b(AI|model|Gemini|LLM|prompt)\b/i;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api client: answers that did not come from the QueryFlow server", () => {
  it("turns a hosting provider's JSON 404 into SERVER_UNREACHABLE", async () => {
    // What Vercel answers for /api/... when no server is deployed there.
    respond(404, JSON.stringify({ error: { code: "NOT_FOUND", message: "The page could not be found" } }), {
      "content-type": "application/json",
      "x-vercel-error": "NOT_FOUND",
    });
    const error = await failure(() => api.post("/auth/login", { email: "demo@queryflow.test", password: "x" }));
    expect(error.code).toBe(SERVER_UNREACHABLE);
    expect(error.status).toBe(404);
    expect(error.message).not.toMatch(/page could not be found/i);
    expect(error.message).toMatch(/can't reach its server at this address/);
    expect(error.details).toMatchObject({ status: 404, path: "/api/v1/auth/login", host_error: "NOT_FOUND" });

    const info = describeError(error);
    expect(info.title).toBe("Can't reach the QueryFlow server");
    expect(info.support).toEqual(["HTTP status: 404", "Address: /api/v1/auth/login", "Host response: NOT_FOUND"]);
    expect(`${info.title} ${info.message}`).not.toMatch(FORBIDDEN_WORDS);
  });

  it("treats JSON without the full envelope as foreign even without the host header", async () => {
    respond(404, JSON.stringify({ error: { code: "NOT_FOUND", message: "The page could not be found" } }));
    expect((await failure(() => api.get("/health"))).code).toBe(SERVER_UNREACHABLE);
  });

  it("handles HTML and plain-text error pages", async () => {
    respond(404, "<!doctype html><title>404</title>", { "content-type": "text/html" });
    expect((await failure(() => api.get("/health"))).code).toBe(SERVER_UNREACHABLE);

    respond(500, "A server error has occurred\n\nFUNCTION_INVOCATION_FAILED", { "x-vercel-error": "FUNCTION_INVOCATION_FAILED" });
    const crashed = await failure(() => api.get("/health"));
    expect(crashed.code).toBe(SERVER_UNREACHABLE);
    expect(crashed.message).toMatch(/right now/);

    respond(502, "Bad Gateway");
    expect((await failure(() => api.get("/health"))).code).toBe(SERVER_UNREACHABLE);
  });

  it("reports host time-outs and body limits in plain words", async () => {
    respond(504, "An error occurred with your deployment\n\nFUNCTION_INVOCATION_TIMEOUT", { "x-vercel-error": "FUNCTION_INVOCATION_TIMEOUT" });
    const slow = await failure(() => api.post("/ai/sql-drafts", { question: "x" }));
    expect(slow.code).toBe(SERVER_TIMEOUT);
    expect(slow.message).not.toMatch(FORBIDDEN_WORDS);

    respond(413, "Request Entity Too Large", { "x-vercel-error": "FUNCTION_PAYLOAD_TOO_LARGE" });
    expect((await failure(() => api.get("/health"))).code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("treats a web page answering an API call as a missing server", async () => {
    respond(200, "<!doctype html><div id=root></div>", { "content-type": "text/html; charset=utf-8" });
    const error = await failure(() => api.get("/health"));
    expect(error.code).toBe(SERVER_UNREACHABLE);
    expect(error.details).toMatchObject({ status: 200, path: "/api/v1/health" });

    respond(200, "not json", { "content-type": "application/json" });
    expect((await failure(() => api.get("/health"))).code).toBe(SERVER_UNREACHABLE);
  });

  it("turns a network failure into SERVER_UNREACHABLE but lets aborts through", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const offline = await failure(() => api.get("/health"));
    expect(offline.code).toBe(SERVER_UNREACHABLE);
    expect(offline.status).toBe(0);
    expect(describeError(offline).support).toContain("No answer (network)");

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new DOMException("aborted", "AbortError"))));
    await expect(api.get("/health")).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("api client: QueryFlow's own errors", () => {
  it("keeps the server's envelope", async () => {
    respond(401, JSON.stringify({ error: { code: "INVALID_CREDENTIALS", message: "Wrong email or password.", details: {} } }), {
      "content-type": "application/json",
    });
    const error = await failure(() => api.post("/auth/login", { email: "a@b.c", password: "x" }));
    expect(error.code).toBe("INVALID_CREDENTIALS");
    expect(error.message).toBe("Wrong email or password.");
  });

  it("explains a database that is not set up, with the server note behind 'Details for support'", async () => {
    const body = {
      error: {
        code: "SERVICE_NOT_CONFIGURED",
        message: "QueryFlow's database isn't set up on this server yet, so nobody can sign in.",
        details: { server_note: "No database is connected to this deployment.", retry_after_s: 10 },
      },
    };
    respond(503, JSON.stringify(body), { "content-type": "application/json", "retry-after": "10" });
    const error = await failure(() => api.get("/health"));
    expect(error.code).toBe("SERVICE_NOT_CONFIGURED");
    const info = describeError(error);
    expect(info.title).toBe("QueryFlow isn't set up yet");
    expect(info.lines.join(" ")).not.toMatch(/No database is connected/);
    expect(info.support).toContain("Server note: No database is connected to this deployment.");
  });

  it("returns parsed JSON for successful calls", async () => {
    respond(200, JSON.stringify({ status: "ok" }), { "content-type": "application/json" });
    await expect(api.get<{ status: string }>("/health")).resolves.toEqual({ status: "ok" });
  });
});
