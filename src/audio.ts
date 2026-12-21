import type { LiveSendRealtimeInputParameters } from "@google/genai";

export function encodePCM(samples: Float32Array): string {
  const bytes = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const value = Number.isFinite(samples[i]) ? Math.max(-1, Math.min(1, samples[i])) : 0;
    bytes.writeInt16LE(Math.round(value * (value < 0 ? 32768 : 32767)), i * 2);
  }
  return bytes.toString("base64");
}

export function decodePCM(data: string): Float32Array {
  if (data.length > 128_000 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
    throw new Error("Invalid PCM frame");
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length % 2) throw new Error("Invalid PCM frame");
  const samples = new Float32Array(bytes.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
  return samples;
}

const SILENT_KEEPALIVE = encodePCM(new Float32Array(320));

export class AudioPipe {
  private queue: Float32Array[] = [];
  private count = 0;
  private voicedAt = -Infinity;
  private sentAt = 0;
  private streaming = false;
  get queuedSamples(): number { return this.count; }

  capture(samples: Float32Array, now: number): void {
    if (!samples.length) return;
    let power = 0;
    for (const value of samples) if (Number.isFinite(value)) power += value * value;
    if (samples.length && Math.sqrt(power / samples.length) >= 0.008) this.voicedAt = now;
    if (now - this.voicedAt > 600) return;
    // Keep at most 250 ms. Drop stale speech rather than accumulate latency.
    const frame = samples.length > 4000 ? samples.slice(-4000) : samples.slice();
    while (this.count + frame.length > 4000 && this.queue.length) this.count -= this.queue.shift()!.length;
    this.queue.push(frame);
    this.count += frame.length;
  }

  tick(now: number, send: (value: LiveSendRealtimeInputParameters) => void): void {
    if (this.queue.length) {
      for (const samples of this.queue) send({ audio: { data: encodePCM(samples), mimeType: "audio/pcm;rate=16000" } });
      this.queue = [];
      this.count = 0;
      this.sentAt = now;
      this.streaming = true;
    } else if (this.streaming && now - this.voicedAt > 600) {
      send({ audioStreamEnd: true });
      this.streaming = false;
      this.sentAt = now;
    } else if (!this.streaming && now - this.sentAt >= 10_000) {
      send({ audio: { data: SILENT_KEEPALIVE, mimeType: "audio/pcm;rate=16000" } });
      send({ audioStreamEnd: true });
      this.sentAt = now;
    }
  }

  clear(): void {
    this.queue = [];
    this.count = 0;
    this.voicedAt = -Infinity;
    this.streaming = false;
  }
}
