import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, SERVER_UNREACHABLE } from "@/lib/api/client";
import { databaseDown, isServerProblem, noticeFor } from "./serverNotice";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sign-in page server notices", () => {
  it("names the missing piece of setup", () => {
    const notConfigured = (reason?: string) =>
      noticeFor(new ApiError(503, "SERVICE_NOT_CONFIGURED", "x", reason ? { reason } : {}));
    expect(notConfigured("no_database").body).toContain("database isn't connected");
    expect(notConfigured("secret_key").body).toContain("required setting is missing");
    expect(notConfigured("secret_key").owner).toContain("APP_SECRET_KEY");
    expect(notConfigured().body).not.toContain("database isn't connected");
  });

  it("only blames the internet connection when the browser is offline", () => {
    const network = new ApiError(0, SERVER_UNREACHABLE, "x", { status: 0 });
    vi.stubGlobal("navigator", { onLine: true });
    expect(noticeFor(network).title).toBe("Can't reach QueryFlow right now");
    vi.stubGlobal("navigator", { onLine: false });
    expect(noticeFor(network).title).toBe("You seem to be offline");
  });

  it("explains a database that stopped answering after start-up", () => {
    const problem = databaseDown();
    expect(isServerProblem(problem)).toBe(true);
    expect(noticeFor(problem).title).toBe("The database is waking up");
  });
});
