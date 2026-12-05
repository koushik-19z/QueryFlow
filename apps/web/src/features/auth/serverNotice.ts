import { ApiError, isApiError, SERVER_TIMEOUT, SERVER_UNREACHABLE } from "@/lib/api/client";

const SERVER_PROBLEM_CODES = new Set<string>([SERVER_UNREACHABLE, SERVER_TIMEOUT, "SERVICE_NOT_CONFIGURED", "SERVICE_UNAVAILABLE"]);

/** True for errors that mean "the QueryFlow server can't serve anyone right now", as opposed to a form error. */
export function isServerProblem(error: unknown): boolean {
  return isApiError(error) && SERVER_PROBLEM_CODES.has(error.code);
}

/** The problem the sign-in page shows when /health/ready says the platform database isn't answering. */
export function databaseDown(): ApiError {
  return new ApiError(503, "SERVICE_UNAVAILABLE", "QueryFlow couldn't connect to its database. Wait a few seconds and try again.", {
    path: "/api/v1/health/ready",
    server_note: "The readiness check could not reach the platform database.",
  });
}

function browserIsOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export interface NoticeText {
  title: string;
  body: string;
  owner?: string;
  icon: "offline" | "database";
}

/** Plain-language title and explanation for a server problem (see isServerProblem). */
export function noticeFor(error: unknown): NoticeText {
  const code = isApiError(error) ? error.code : "";
  const status = isApiError(error) ? error.status : 0;
  if (code === "SERVICE_NOT_CONFIGURED") {
    const reason = isApiError(error) ? error.details.reason : undefined;
    if (reason === "no_database") {
      return {
        icon: "database",
        title: "QueryFlow isn't set up yet",
        body: "The site is running, but its database isn't connected yet, so nobody can sign in.",
        owner: "If you run this site: connect a database to it and deploy again. The deployment guide explains each step.",
      };
    }
    if (reason === "secret_key") {
      return {
        icon: "database",
        title: "QueryFlow isn't set up yet",
        body: "The site is running, but a required setting is missing, so nobody can sign in.",
        owner: "If you run this site: add the APP_SECRET_KEY setting and deploy again. The deployment guide explains how.",
      };
    }
    return {
      icon: "database",
      title: "QueryFlow isn't set up yet",
      body: "The site is running, but its setup isn't finished, so nobody can sign in.",
      owner: "If you run this site: open Details for support below to see what's missing, then follow the deployment guide.",
    };
  }
  if (code === "SERVICE_UNAVAILABLE") {
    return {
      icon: "database",
      title: "The database is waking up",
      body: "QueryFlow couldn't reach its database just now. This usually clears within a few seconds.",
    };
  }
  if (code === SERVER_TIMEOUT) {
    return { icon: "offline", title: "The server is slow to answer", body: "QueryFlow's server took too long to answer. It may be starting up. Try again in a moment." };
  }
  if (status === 0) {
    if (browserIsOffline()) {
      return { icon: "offline", title: "You seem to be offline", body: "Your device isn't connected to the internet. Check your connection, then try again." };
    }
    return {
      icon: "offline",
      title: "Can't reach QueryFlow right now",
      body: "QueryFlow's server didn't answer. Check your connection, or the server may be restarting. Try again in a moment.",
    };
  }
  if (status === 404 || status === 405 || status === 200) {
    return {
      icon: "offline",
      title: "QueryFlow's server isn't running at this address",
      body: "This page opened, but the part of QueryFlow that signs you in and runs queries isn't answering here, so signing in won't work yet.",
      owner: "If you run this site: the server has to be deployed together with the web app. The deployment guide explains how.",
    };
  }
  return {
    icon: "offline",
    title: "Can't reach the QueryFlow server",
    body: "QueryFlow's server isn't answering right now. It may be starting up or having a problem. Try again in a moment.",
  };
}
