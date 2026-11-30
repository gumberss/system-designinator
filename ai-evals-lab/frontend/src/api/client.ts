export class ApiError extends Error {
  status: number;
  payload: unknown;

  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

interface ValidationItem {
  loc?: (string | number)[];
  msg?: string;
}

function errorMessage(data: unknown, status: number, statusText: string): string {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    const err = record.error as { message?: string } | undefined;
    if (err?.message) return err.message;
    const detail = record.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((d: ValidationItem) => {
          const loc = (d.loc ?? []).filter((p) => p !== "body").join(".");
          return loc ? `${loc}: ${d.msg ?? "invalid"}` : d.msg ?? "invalid";
        })
        .join("; ");
    }
  }
  return `Request failed (${status}${statusText ? ` ${statusText}` : ""})`;
}

export interface ApiResponse<T> {
  data: T;
  status: number;
  headers: Headers;
}

export async function requestFull<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse<T>> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Cannot reach the API. Is the backend running on port 8000?", 0, null);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) throw new ApiError(errorMessage(data, res.status, res.statusText), res.status, data);
  return { data: data as T, status: res.status, headers: res.headers };
}

export async function request<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  return (await requestFull<T>(method, path, body, headers)).data;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>("POST", path, body ?? {}, headers),
  del: <T>(path: string) => request<T>("DELETE", path),
};

export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `key-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function qs(params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") search.set(k, String(v));
  const s = search.toString();
  return s ? `?${s}` : "";
}
