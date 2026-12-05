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

async function toApiError(response: Response): Promise<ApiError> {
  let code = "HTTP_ERROR";
  let message = `Request failed (${response.status}).`;
  let details: Record<string, unknown> = {};
  try {
    const text = await response.text();
    if (text) {
      const body: unknown = JSON.parse(text);
      if (body && typeof body === "object" && "error" in body) {
        const err = (body as { error: { code?: unknown; message?: unknown; details?: unknown } }).error;
        if (err && typeof err === "object") {
          if (typeof err.code === "string") code = err.code;
          if (typeof err.message === "string") message = err.message;
          if (err.details && typeof err.details === "object") details = err.details as Record<string, unknown>;
        }
      }
    }
  } catch {
    // Non-JSON error body (for example a proxy error page): keep the generic message.
  }
  if (code === "HTTP_ERROR") {
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      code = "API_UNAVAILABLE";
      message = "The QueryFlow API is not reachable right now. Check that the server is running and try again.";
    } else if (response.status === 401) {
      code = "UNAUTHENTICATED";
      message = "Your session has expired. Please sign in again.";
    }
  }
  return new ApiError(response.status, code, message, details);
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

  let response: Response;
  try {
    response = await fetch(buildUrl(options.path, options.params), {
      method: options.method,
      headers,
      body: payload,
      signal: options.signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "NETWORK_ERROR", "Could not reach the QueryFlow API. Check your connection and that the server is running.");
  }

  if (!response.ok) {
    const error = await toApiError(response);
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
    throw new ApiError(response.status, "INVALID_RESPONSE", "The server returned a response that is not valid JSON.");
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
