import { z } from "zod";
import { PlatformError, type Delivery, type Outcome } from "./types";

export const id = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+$/)
  .refine((value) => value !== "." && value !== "..");

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export function jsonPost(token: string, body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function remote(
  request: typeof fetch,
  url: string | URL,
  init: RequestInit,
  operation: string,
  ambiguous = false,
): Promise<Response> {
  try {
    return await request(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new PlatformError(
      `${operation}: no response received.`,
      ambiguous ? "needs_check" : "retry",
    );
  }
}

export function retryAfter(response: Response): number | undefined {
  const header = response.headers.get("Retry-After");
  if (!header) return undefined;
  const delay = /^\d+$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined;
}

export function rejected(response: Response): boolean {
  return [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(
    response.status,
  );
}

export function requireOk(
  response: Response,
  operation: string,
  ambiguous = false,
): void {
  if (response.ok) return;
  const disposition =
    ambiguous && !rejected(response)
      ? "needs_check"
      : response.status >= 500 || [408, 429].includes(response.status)
        ? "retry"
        : "failed";
  throw new PlatformError(
    `${operation}: HTTP ${response.status}.`,
    disposition,
    retryAfter(response),
  );
}

export async function read<T>(
  response: Response,
  schema: z.ZodType<T>,
  operation: string,
  ambiguous = false,
): Promise<T> {
  const value: unknown = await response.json().catch(() => undefined);
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new PlatformError(
      `${operation}: unexpected response.`,
      ambiguous ? "needs_check" : "retry",
    );
  return parsed.data;
}

export function httpsMedia(d: Delivery): string {
  try {
    const value = d.mediaUrl();
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash
    )
      return value;
  } catch {
    // The callback may throw an error containing the signed URL.
  }
  throw new PlatformError("A usable HTTPS media URL is required.");
}

export function processing(delayMs: number, note?: string): Outcome {
  return note === undefined
    ? { state: "processing", delayMs }
    : { state: "processing", delayMs, note };
}

export function uncertain(note: string): Outcome {
  return { state: "needs_check", note };
}
