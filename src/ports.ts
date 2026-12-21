/** Provider-neutral PCM16 voice contract. Wire formats belong in adapters. */
export interface ProviderConfig {
  provider: string;
  protocol: string;
  model: string;
  apiKey: string;
  endpoint: string;
  voice?: string;
  auth: "google-key" | "bearer" | "api-key";
}
export interface AudioPosition { itemId: string; contentIndex: number; playedMs: number }
export interface VoiceInterruption { responseId?: string; audio: AudioPosition[] }
export interface VoiceEvent {
  resume?: { resumable: boolean; handle?: string };
  goAway?: boolean;
  toolCalls?: { id: string; name: string; args?: Record<string, unknown> }[];
  cancelledToolCalls?: string[];
  response?: { id: string; phase: "started" | "done" };
  audio?: { data: string; sampleRate: number; responseId?: string; itemId?: string; contentIndex?: number }[];
  interrupted?: boolean;
  turnComplete?: boolean;
}
export interface VoiceConnectOptions {
  instructions: string;
  signal: AbortSignal;
  resumeHandle?: string;
  callbacks: {
    onmessage(event: VoiceEvent): void;
    onclose(event: { code: number; reason: string }): void;
    onerror(event: { message: string }): void;
  };
}
export interface LiveSession {
  readonly bufferedAmount: number;
  sendAudio(pcm16Base64: string): void;
  endAudio(): void;
  keepalive(): void;
  sendText(text: string): void;
  sendToolResult(id: string, name: string, result: Record<string, unknown>): void;
  interrupt(value: VoiceInterruption): void;
  close(): void;
}
export interface LiveAdapter {
  readonly id: string;
  readonly inputRate: number;
  readonly outputRate: number;
  readonly supportsResumption: boolean;
  connect(config: ProviderConfig, options: VoiceConnectOptions): Promise<LiveSession>;
}
export interface Capture { stop(): void }
export interface CaptureOpening { wait(): Promise<Capture>; cancel(): void }
export interface Playback { write(samples: Float32Array): void; stop(): void; end(): Promise<void> }
export interface Runtime {
  adapter: LiveAdapter;
  capture(rate: number, callback: (error: Error | null, samples: Float32Array) => void): CaptureOpening;
  playback(rate: number): Playback;
  now(): number;
}
export interface Host {
  systemPrompt(): string[];
  history(): readonly unknown[];
  idle(): boolean;
  dispatch(content: string, details: { callId: string; token: string }): void;
  widget(status: string | undefined): void;
  notify(message: string): void;
  every(callback: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}
export const DELEGATION_TYPE = "omp-live-delegation";
