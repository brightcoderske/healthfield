/**
 * The only place the app talks to the server. Every failure (no signal, a slow server, a page
 * that is not JSON) becomes an ApiError with a sentence a customer can read, so no screen has
 * to guard against anything else.
 */
export const SITE_URL = "https://www.healthfieldpharmacy.co.ke";
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || SITE_URL).replace(/\/$/, "");
const TIMEOUT_MS = 20_000;
/** A photo over a slow mobile connection needs longer than a question does. */
const UPLOAD_TIMEOUT_MS = 120_000;

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Options = { method?: "GET" | "POST"; body?: unknown; form?: FormData; token?: string | null };

async function once<T>(path: string, { method = "GET", body, form, token }: Options): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), form ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
  try {
    const response = await fetch(`${API_URL}/v1/app/${path}`, {
      method,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    // The host can answer with a web page (its bot check, or a proxy error) even with status 200.
    const data: unknown = await response.json().catch(() => null);
    if (!data || typeof data !== "object") throw new ApiError(502, "The pharmacy's server is not answering properly. Please try again shortly.");
    if (!response.ok) {
      const { error, code } = data as { error?: unknown; code?: unknown };
      throw new ApiError(response.status, typeof error === "string" ? error : "Something went wrong. Please try again.", typeof code === "string" ? code : undefined);
    }
    return data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, controller.signal.aborted ? "This is taking too long. Check your connection and try again." : "No connection. Check your internet and try again.");
  } finally {
    clearTimeout(timer);
  }
}

/** Reading is tried twice, because phones lose signal for a moment all the time. Sending never is. */
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  try {
    return await once<T>(path, options);
  } catch (error) {
    const passing = error instanceof ApiError && (error.status === 0 || error.status >= 502);
    if (!passing || (options.method ?? "GET") !== "GET") throw error;
    await new Promise((resolve) => setTimeout(resolve, 800));
    return once<T>(path, options);
  }
}
