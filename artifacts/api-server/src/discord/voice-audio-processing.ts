import { spawn } from "node:child_process";

const MAX_INPUT_BYTES = 12 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 24 * 1024 * 1024;
const FILTER_TIMEOUT_MS = 10_000;

/**
 * Apply very mild local noise reduction to a cloned-voice response.
 * The input is returned as a 48 kHz stereo WAV so Discord can play it directly.
 */
export async function reduceClonedVoiceAirNoise(audio: Buffer): Promise<Buffer> {
  if (!audio.length || audio.length > MAX_INPUT_BYTES) throw new Error("Invalid voice audio size");

  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("ffmpeg", [
        "-hide_banner",
        "-loglevel", "error",
        "-nostdin",
        "-i", "pipe:0",
        "-af", "highpass=f=75,afftdn=nr=3:nf=-45:tn=1",
        "-ac", "2",
        "-ar", "48000",
        "-c:a", "pcm_s16le",
        "-f", "wav",
        "pipe:1",
      ], { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      reject(new Error("Unable to start local voice cleanup"));
      return;
    }

    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(Buffer.concat(chunks));
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("Local voice cleanup timed out"));
    }, FILTER_TIMEOUT_MS);

    child.stdout?.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish(new Error("Local voice cleanup output is too large"));
        return;
      }
      chunks.push(chunk);
    });
    child.once("error", () => finish(new Error("Local voice cleanup failed")));
    child.once("close", (code) => {
      if (code !== 0 || outputBytes <= 44) {
        finish(new Error("Local voice cleanup returned invalid audio"));
      } else {
        finish();
      }
    });
    child.stdin?.once("error", () => finish(new Error("Local voice cleanup input failed")));
    child.stdin?.end(audio);
  });
}
