// Bounded helpers for outbound HTTP calls.
//
// Several command handlers used the global fetch() with no timeout and
// buffered whole response bodies (user-supplied attachment images, logos,
// TTS audio). A slow or hostile upstream could then hang a command forever
// or exhaust memory. These helpers give every such call a deadline and,
// for binary downloads, a hard size cap enforced while streaming.

export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
export const MAX_IMAGE_DOWNLOAD_BYTES = 10 * 1024 * 1024;

export interface FetchWithTimeoutOptions extends RequestInit {
  /** Deadline for the whole request; defaults to DEFAULT_FETCH_TIMEOUT_MS. */
  timeoutMs?: number;
}

/**
 * fetch() with a deadline. A caller-supplied signal is honoured as well:
 * whichever aborts first wins.
 */
export async function fetchWithTimeout(
  url: string | URL,
  options: FetchWithTimeoutOptions = {},
): Promise<Response> {
  const { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, signal, ...init } = options;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  return fetch(url, { ...init, signal: combined });
}

/**
 * Read a response body into a Buffer, rejecting as soon as it exceeds
 * maxBytes instead of buffering an unbounded download. The declared
 * Content-Length is checked first so oversized bodies fail fast.
 */
export async function readBoundedBuffer(
  response: Response,
  maxBytes: number = MAX_IMAGE_DOWNLOAD_BYTES,
): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`response_too_large:${declared}>${maxBytes}`);
  }
  if (!response.body) return Buffer.alloc(0);

  const chunks: Buffer[] = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`response_too_large:${total}>${maxBytes}`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** Convenience: download a binary resource with timeout + size cap. */
export async function downloadBoundedBuffer(
  url: string | URL,
  options: FetchWithTimeoutOptions & { maxBytes?: number } = {},
): Promise<Buffer> {
  const { maxBytes, ...fetchOptions } = options;
  const response = await fetchWithTimeout(url, fetchOptions);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`http_${response.status}`);
  }
  return readBoundedBuffer(response, maxBytes);
}
