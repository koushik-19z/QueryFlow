// Low-level fetch client: /api/v1 prefix, bearer token, error envelope -> ApiError, 401 -> session reset.
// The only secret the browser ever holds is the application JWT (never a database credential or model key).

export const API_BASE = "/api/v1";
export const TOKEN_KEY = "qf.token";

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

// ---- token (memory + sessionStorage) -------------------------------------------------------

let memoryToken: string | null = null;
let tokenLoaded = false;

export function getToken(): string | null {
  if (!tokenLoaded) {
    tokenLoaded = true;
    try {
      memoryToken = window.sessionStorage.getItem(TOKEN_KEY);
    } catch {
      memoryToken = null;
    }
  }
  return memoryToken;
}

export function setToken(token: string | null): void {
  memoryToken = token;
  tokenLoaded = true;
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage may be unavailable (private mode); the in-memory token still works for this tab.
  }
}

// ---- 401 handling ----------------------------------------------------------------------------

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

/** Registered once by AuthProvider. Called when an authenticated request answers 401. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

// ---- request core ----------------------------------------------------------------------------

function buildUrl(path: string, params?: QueryParams): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  const url = clean.startsWith(API_BASE) ? clean : `${API_BASE}${clean}`;
  if (!params) return url;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${url}?${qs}` : url;
}

/** Codes the client produces itself when the answer did not come from the QueryFlow server. */
export const SERVER_UNREACHABLE = "SERVER_UNREACHABLE";
export const SERVER_TIMEOUT = "SERVER_TIMEOUT";

const UNREACHABLE_HERE =
  "QueryFlow can't reach its server at this address. The page opened, but the part of QueryFlow that signs you in and runs queries isn't answering here.";
const UNREACHABLE_NOW = "QueryFlow can't reach its server right now. It may be starting up or having a problem. Wait a moment and try again.";
const UNREACHABLE_OFFLINE = "QueryFlow's server didn't answer. Check your connection, or the server may be restarting. Try again in a moment.";

function pathOf(url: string): string {
  return url.split("?")[0];
}

/**
 * The QueryFlow server always answers errors with {"error": {"code", "message", "details"}}.
 * Anything else (a hosting provider's "page not found", a proxy error page, an HTML page)
 * means the request never reached QueryFlow.
 */
function envelopeOf(text: string, response: Response): { code: string; message: string; details: Record<string, unknown> } | null {
  if (response.headers.get("x-vercel-error")) return null; // answered by the host, not by QueryFlow
  if (!text) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || !("error" in body)) return null;
  const err = (body as { error: unknown }).error;
  if (!err || typeof err !== "object") return null;
  const { code, message, details } = err as { code?: unknown; message?: unknown; details?: unknown };
  if (typeof code !== "string" || typeof message !== "string" || !details || typeof details !== "object" || Array.isArray(details)) return null;
  return { code, message, details: details as Record<string, unknown> };
}

/** An error for a response that did not come from the QueryFlow server. */
export function notFromServer(status: number, url: string, hostError?: string | null): ApiError {
  const details: Record<string, unknown> = { status, path: pathOf(url) };
  if (hostError) details.host_error = hostError;
  if (status === 0) return new ApiError(0, SERVER_UNREACHABLE, UNREACHABLE_OFFLINE, details);
  if (status === 408 || status === 504)
    return new ApiError(status, SERVER_TIMEOUT, "The server took too long to answer. Try again; if it keeps happening, try something smaller.", details);
  if (status === 413) return new ApiError(status, "PAYLOAD_TOO_LARGE", "That's more than this server accepts in one go. Try a smaller file.", details);
  if (status === 429) return new ApiError(status, "RATE_LIMITED", "Too many requests in a short time. Wait a moment and try again.", details);
  if (status === 401) return new ApiError(status, "UNAUTHENTICATED", "Your session has expired. Please sign in again.", details);
  if (status === 404 || status === 405 || status === 200) return new ApiError(status, SERVER_UNREACHABLE, UNREACHABLE_HERE, details);
  return new ApiError(status, SERVER_UNREACHABLE, UNREACHABLE_NOW, details);
}

export async function toApiError(response: Response, url: string = response.url): Promise<ApiError> {
  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  const envelope = envelopeOf(text, response);
  if (!envelope) return notFromServer(response.status, url, response.headers.get("x-vercel-error"));
  return new ApiError(response.status, envelope.code, envelope.message, envelope.details);
}

function isHtml(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").toLowerCase().includes("text/html");
}

interface RequestOptions {
  method: string;
  path: string;
  params?: QueryParams;
  body?: unknown;
  form?: FormData;
  signal?: AbortSignal;
}

async function send(options: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload: BodyInit | undefined;
  if (options.form) {
    payload = options.form; // the browser sets the multipart boundary
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(options.body);
  }

  const url = buildUrl(options.path, options.params);
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method,
      headers,
      body: payload,
      signal: options.signal,
    });
  } catch (cause) {
    if ((cause instanceof DOMException || cause instanceof Error) && cause.name === "AbortError") throw cause;
    throw notFromServer(0, url);
  }

  // A web page instead of data: the address answered with the app's own page (no server behind /api).
  if (response.ok && isHtml(response)) throw notFromServer(200, url);

  if (!response.ok) {
    const error = await toApiError(response, url);
    // INVALID_CREDENTIALS is also a 401 but is a form error, not an expired session.
    if (response.status === 401 && error.code !== "INVALID_CREDENTIALS" && token) {
      setToken(null);
      unauthorizedHandler?.();
    }
    throw error;
  }
  return response;
}

async function json<T>(options: RequestOptions): Promise<T> {
  const response = await send(options);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw notFromServer(200, buildUrl(options.path, options.params));
  }
}

export const api = {
  get<T>(path: string, params?: QueryParams, signal?: AbortSignal): Promise<T> {
    return json<T>({ method: "GET", path, params, signal });
  },
  post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return json<T>({ method: "POST", path, body: body === undefined ? {} : body, signal });
  },
  put<T>(path: string, body?: unknown): Promise<T> {
    return json<T>({ method: "PUT", path, body: body === undefined ? {} : body });
  },
  patch<T>(path: string, body?: unknown): Promise<T> {
    return json<T>({ method: "PATCH", path, body: body === undefined ? {} : body });
  },
  delete<T = void>(path: string): Promise<T> {
    return json<T>({ method: "DELETE", path });
  },
  upload<T>(path: string, form: FormData, signal?: AbortSignal): Promise<T> {
    return json<T>({ method: "POST", path, form, signal });
  },
  async blob(path: string, params?: QueryParams): Promise<Blob> {
    const response = await send({ method: "GET", path, params });
    return response.blob();
  },
  /** Like blob() but also exposes response headers (for example X-QueryFlow-Truncated). */
  async blobWithHeaders(path: string, params?: QueryParams): Promise<{ blob: Blob; headers: Headers }> {
    const response = await send({ method: "GET", path, params });
    return { blob: await response.blob(), headers: response.headers };
  },
};

/** Safe, user-facing message for any thrown value. */
export function errorMessage(error: unknown, fallback = "Something went wrong."): string {
  if (isApiError(error)) return error.message || fallback;
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}
