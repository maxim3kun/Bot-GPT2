import { TransportMetadataCache } from "./transport-metadata-cache.js";
import { API, type TokenResponse } from "./mobility-database-config.js";

export class MobilityDatabaseTransportClientCore {
  private accessToken?: { value: string; expiresAt: number };
  private tokenPending?: Promise<string>;

  constructor(
    protected readonly fetcher: typeof fetch = fetch,
    protected readonly now = Date.now,
    readonly metadata = new TransportMetadataCache(),
    protected readonly refreshToken: () => string | undefined = () => process.env.MOBILITY_DATABASE_REFRESH_TOKEN,
  ) {}

  protected async request(url: string, init: RequestInit, timeoutMs = 5_000): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try { return await this.fetcher(url, { redirect: "error", ...init, signal: controller.signal }); }
    catch { throw new Error("Mobility Database request failed or timed out"); }
    finally { clearTimeout(timer); }
  }

  protected async readBody(response: Response, maxBytes: number, timeoutMs: number): Promise<Uint8Array> {
    if (!response.body) throw new Error("Mobility Database response is empty");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let timedOut = false;
    const reading = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error("Mobility Database response is too large");
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      return bytes;
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        void reader.cancel().catch(() => undefined);
        reject(new Error("Mobility Database response body timed out"));
      }, timeoutMs);
      timer.unref?.();
    });
    try { return await Promise.race([reading, timeout]); }
    finally {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        await reader.cancel().catch(() => undefined);
        await reading.catch(() => undefined);
      }
      reader.releaseLock();
    }
  }

  protected async json<T>(response: Response, timeoutMs = 5_000): Promise<T> {
    if (!response.ok) throw new Error(`Mobility Database returned HTTP ${response.status}`);
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > 4 * 1024 * 1024) throw new Error("Mobility Database response is too large");
    const text = new TextDecoder().decode(await this.readBody(response, 4 * 1024 * 1024, timeoutMs));
    try { return JSON.parse(text) as T; } catch { throw new Error("Mobility Database returned invalid JSON"); }
  }

  protected token(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > this.now() + 60_000) return Promise.resolve(this.accessToken.value);
    if (this.tokenPending) return this.tokenPending;
    const refresh = this.refreshToken()?.trim();
    if (!refresh) return Promise.reject(new Error("Mobility Database OAuth is not configured"));
    const pending = (async () => {
      const response = await this.request(`${API}/v1/tokens/access`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ refresh_token: refresh }),
      });
      const body = await this.json<TokenResponse>(response);
      if (typeof body.access_token !== "string" || !body.access_token) {
        throw new Error("Mobility Database did not return an access token");
      }
      const publishedExpiry = typeof body.expiration_datetime_utc === "string"
        ? Date.parse(body.expiration_datetime_utc) : NaN;
      const expiresAt = Number.isFinite(publishedExpiry) ? publishedExpiry : this.now() + 55 * 60_000;
      this.accessToken = { value: body.access_token, expiresAt };
      return body.access_token;
    })().finally(() => { this.tokenPending = undefined; });
    this.tokenPending = pending;
    return pending;
  }

  protected async apiJson<T>(url: string, timeoutMs = 5_000): Promise<T> {
    const token = await this.token();
    const response = await this.request(url, { headers: { authorization: `Bearer ${token}` } }, timeoutMs);
    return this.json<T>(response, timeoutMs);
  }
}
