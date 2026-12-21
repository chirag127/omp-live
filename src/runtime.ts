import type { LiveAdapter, Runtime } from "./ports.ts";

/** Loaded on explicit start only, never while registering the extension. */
export async function nativeRuntime(adapter: LiveAdapter): Promise<Runtime> {
  // Platform-specific native binaries may be unavailable; registering the extension must still work.
  const { AudioCapture, AudioPlayback } = await import("@oh-my-pi/pi-natives");
  return {
    adapter,
    capture: (rate, callback) => AudioCapture.open(rate, callback),
    playback: rate => new AudioPlayback(rate),
    now: () => performance.now(),
  };
}
