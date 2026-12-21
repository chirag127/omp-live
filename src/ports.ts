import type { LiveConnectParameters, LiveSendClientContentParameters, LiveSendRealtimeInputParameters, LiveSendToolResponseParameters } from "@google/genai";

export interface LiveSession {
  readonly bufferedAmount: number;
  sendRealtimeInput(value: LiveSendRealtimeInputParameters): void;
  sendClientContent(value: LiveSendClientContentParameters): void;
  sendToolResponse(value: LiveSendToolResponseParameters): void;
  close(): void;
}
export interface Capture { stop(): void }
export interface CaptureOpening { wait(): Promise<Capture>; cancel(): void }
export interface Playback { write(samples: Float32Array): void; stop(): void; end(): Promise<void> }
export interface Runtime {
  connect(key: string, params: LiveConnectParameters): Promise<LiveSession>;
  capture(callback: (error: Error | null, samples: Float32Array) => void): CaptureOpening;
  playback(): Playback;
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
export const DELEGATION_TYPE = "omp-gemini-voice-delegation";
