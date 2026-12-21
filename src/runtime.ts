import type { Runtime } from "./ports.ts";
import { connectLive } from "./transport.ts";

/** Loaded on explicit start only, never while registering the extension. */
export async function nativeRuntime(): Promise<Runtime> {
  // Platform-specific native binaries may be unavailable; registering the extension must still work.
  const { AudioCapture, AudioPlayback } = await import("@oh-my-pi/pi-natives");
  return {
    connect: connectLive,
    capture: callback => AudioCapture.open(16_000, callback),
    playback: () => new AudioPlayback(24_000),
    now: () => performance.now(),
  };
}
