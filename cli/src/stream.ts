/** Reading the server's streams: NDJSON from the agent route, server-sent events from the API. */

/** Whole lines become events; the partial last line is returned for the next chunk. A malformed line is skipped. */
export function feedNdjson(buffer: string, chunk: string, onEvent: (event: Record<string, unknown> & { type: string }) => void): string {
  const lines = (buffer + chunk).split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event && typeof event === "object" && typeof (event as { type?: unknown }).type === "string") onEvent(event as Record<string, unknown> & { type: string });
  }
  return rest;
}

/** Each event's data payload; the partial tail is returned for the next chunk. */
export function feedSse(buffer: string, chunk: string, onData: (data: string) => void): string {
  const blocks = (buffer + chunk).replace(/\r\n/g, "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  for (const block of blocks) {
    const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
    if (data) onData(data);
  }
  return rest;
}

export class StallError extends Error {}

/**
 * Reads a response body as text. A body that sends nothing for `stallMs` is given up (the agent route sends an empty
 * line every 10 seconds while it works). `onText` may return true to stop reading.
 */
export async function readBody(response: Response, onText: (text: string) => boolean | void, options: { stallMs: number; signal?: AbortSignal }): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stalled = false;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      void reader.cancel().catch(() => undefined);
    }, options.stallMs);
  };
  const stop = () => void reader.cancel().catch(() => undefined);
  options.signal?.addEventListener("abort", stop, { once: true });
  try {
    arm();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      if (onText(decoder.decode(value, { stream: true })) === true) {
        stop();
        break;
      }
    }
    const tail = decoder.decode();
    if (tail) onText(tail);
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
  }
  if (options.signal?.aborted) throw new DOMException("The turn was stopped.", "AbortError");
  if (stalled) throw new StallError("The answer stopped arriving. Try again.");
}
