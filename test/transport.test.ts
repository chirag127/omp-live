import { expect, test } from "bun:test";
import { createAdapter } from "../src/adapters/protocols.ts";
import type { Socket } from "../src/transport.ts";
import type { ProviderConfig, VoiceEvent } from "../src/ports.ts";
import { category } from "../src/transport.ts";
function fixture(protocol: ProviderConfig["protocol"], timeout = 1000) {
  const sent: unknown[] = [], events: VoiceEvent[] = [], errors: string[] = [];
  let terminated = false, pings = 0, headers: Record<string,string> = {}, url = "";
  const socket: Socket = { readyState: 1, bufferedAmount: 0, binaryType: "arraybuffer", onopen: null, onmessage: null, onclose: null, onerror: null, send: data => { sent.push(JSON.parse(String(data))); return 0; }, close: () => {}, terminate: () => { terminated = true; }, ping: () => { pings++; return 0; } };
  const abort = new AbortController();
  const adapter = createAdapter(protocol, protocol, (address, auth) => { url = address; headers = auth; return socket; }, timeout);
  const pending = adapter.connect({ provider: protocol, protocol, endpoint: "wss://fixture.test", apiKey: "private-key", model: "voice", auth: protocol === "gemini" ? "google-key" : "bearer" }, { signal: abort.signal, instructions: "delegate work", callbacks: { onmessage: event => events.push(event), onerror: error => errors.push(error.message), onclose: () => {} } });
  const emit = (value: unknown) => socket.onmessage?.call(socket as Bun.WebSocket, { data: JSON.stringify(value) } as MessageEvent);
  const open = () => socket.onopen?.call(socket as Bun.WebSocket, {} as Event);
  const ready = () => emit(protocol === "gemini" ? { setupComplete: {} } : { type: "session.updated", session: {} });
  return { socket, pending, sent, events, errors, abort, emit, open, ready, ended: () => terminated, pings: () => pings, auth: () => headers, url: () => url };
}
test("Gemini empty resume handle keeps the established handle and keepalive sends silence then end", async () => {
  const f = fixture("gemini"); f.open(); f.ready(); const session = await f.pending;
  let handle = "prior-handle";
  f.emit({ sessionResumptionUpdate: { resumable: true, newHandle: "" } });
  const resume = f.events.at(-1)?.resume;
  if (resume?.handle) handle = resume.handle;
  expect(handle).toBe("prior-handle"); expect(resume).toEqual({ resumable: true }); expect(f.ended()).toBe(false);
  session.keepalive();
  expect(f.sent.at(-2)).toEqual({ realtimeInput: { audio: { data: Buffer.alloc(640).toString("base64"), mimeType: "audio/pcm;rate=16000" } } });
  expect(f.sent.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } }); session.close();
});
for (const protocol of ["openai", "xai"] as const) {
  test(`${protocol}: end audio preserves speech and supplies silence beyond configured VAD`, async () => {
    const f = fixture(protocol); f.open(); f.ready(); const session = await f.pending;
    expect(JSON.stringify(f.sent[0])).toContain('"silence_duration_ms":500');
    session.sendAudio("AAA="); session.endAudio();
    expect(f.sent.at(-2)).toEqual({ type: "input_audio_buffer.append", audio: "AAA=" });
    expect(f.sent.at(-1)).toEqual({ type: "input_audio_buffer.append", audio: Buffer.alloc(28_800).toString("base64") });
    expect(JSON.stringify(f.sent)).not.toContain("input_audio_buffer.clear"); session.close();
  });
}
test("error and close categories retain actionable distinctions without provider secrets", async () => {
  for (const [raw, safe] of [["401 private-key", "Authentication failed"], ["model_not_found private-key", "Model unavailable"], ["insufficient_quota private-key", "Billing failed"], ["429 rate_limit private-key", "Quota exceeded"]]) {
    expect(category(raw)).toBe(safe);
    const f = fixture("openai"); f.emit({ type: "error", error: { message: raw } });
    await expect(f.pending).rejects.toThrow(safe); expect(f.errors).toEqual([safe]);
    const closed = fixture("gemini");
    closed.socket.onclose?.call(closed.socket as Bun.WebSocket, { code: 1008, reason: raw } as CloseEvent);
    await expect(closed.pending).rejects.toThrow(safe); expect(closed.ended()).toBe(true);
  }
});
for (const protocol of ["openai", "xai"] as const) {
  test(`${protocol}: only successful final output authorizes tools and interruption sends exact positions`, async () => {
    const f = fixture(protocol); f.open(); f.ready(); const session = await f.pending;
    const item = { type: "function_call", status: "completed", id: "i", call_id: "call", name: "delegate", arguments: '{"task":"work"}' };
    f.emit({ type: "response.function_call_arguments.done", call_id: "call", name: "delegate", arguments: item.arguments });
    expect(f.events).toHaveLength(0);
    for (const status of ["cancelled", "incomplete"]) f.emit({ type: "response.done", response: { id: status, status, output: [item] } });
    expect(f.events.flatMap(event => event.toolCalls ?? [])).toHaveLength(0);
    for (const id of ["ok", "ok", "duplicate"]) f.emit({ type: "response.done", response: { id, status: "completed", output: [item, item] } });
    expect(f.events.flatMap(event => event.toolCalls ?? [])).toHaveLength(1);
    session.interrupt({ responseId: "active", audio: [{ itemId: "audio", contentIndex: 2, playedMs: 7.8 }] });
    expect(f.sent.slice(-2)).toEqual([{ type: "response.cancel", response_id: "active" }, { type: "conversation.item.truncate", item_id: "audio", content_index: 2, audio_end_ms: 7 }]);
    session.close();
    const invalid = fixture(protocol); invalid.ready(); const live = await invalid.pending;
    invalid.emit({ type: "response.done", response: { id: "bad", status: "completed", output: [item, { ...item, call_id: "partial", arguments: "{" }] } });
    expect(invalid.events).toHaveLength(0); expect(invalid.ended()).toBe(true); live.close();
    const failed = fixture(protocol); failed.ready(); const failedLive = await failed.pending;
    failed.emit({ type: "response.done", response: { id: "failed", status: "failed", output: [item] } });
    expect(failed.events).toHaveLength(0); failedLive.close();
  });
}
for (const protocol of ["gemini", "openai", "xai"] as const) {
  test(`${protocol}: configured readiness, header auth, audio/text/tools/interruption`, async () => {
    const f = fixture(protocol); let resolved = false; void f.pending.then(() => { resolved = true; });
    f.open(); await Promise.resolve(); expect(resolved).toBe(false);
    expect(f.url()).not.toContain("private-key"); expect(Object.values(f.auth())[0]).toContain("private-key");
    if (protocol === "gemini") expect(f.sent[0]).toMatchObject({ setup: { generationConfig: { responseModalities: ["AUDIO"] } } });
    else expect(f.sent[0]).toMatchObject({ type: "session.update", session: { audio: { input: { format: { type: "audio/pcm", rate: 24000 } } } } });
    f.ready(); const session = await f.pending;
    session.sendAudio("AAA="); session.sendText("hello"); session.sendToolResult("complete-id", "delegate", { answer: "done" }); session.endAudio(); session.keepalive();
    expect(f.pings()).toBe(protocol === "gemini" ? 0 : 1); expect(JSON.stringify(f.sent)).toContain("complete-id");
    if (protocol === "gemini") {
      f.emit({ serverContent: { interrupted: true, turnComplete: true, modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AAA=" } }] } }, toolCall: { functionCalls: [{ id: "full-id", name: "delegate", args: { task: "work" } }] }, sessionResumptionUpdate: { resumable: true, newHandle: "handle" } });
    } else {
      f.emit({ type: "response.function_call_arguments.delta", delta: "{" }); expect(f.events).toHaveLength(0);
      f.emit({ type: "response.function_call_arguments.done", call_id: "full-id", name: "delegate", arguments: '{"task":"work"}' });
      expect(f.events).toHaveLength(0);
      f.emit({ type: "response.created", response: { id: "r" } });
      f.emit({ type: "response.output_audio.delta", response_id: "r", item_id: "a", content_index: 0, delta: "AAA=" }); f.emit({ type: "input_audio_buffer.speech_started" });
      f.emit({ type: "response.done", response: { id: "r", status: "completed", output: [{ type: "function_call", status: "completed", id: "item", call_id: "full-id", name: "delegate", arguments: '{"task":"work"}' }] } });
    }
    expect(f.events.some(event => event.toolCalls?.[0]?.id === "full-id")).toBe(true);
    expect(f.events.some(event => event.interrupted)).toBe(true);
    expect(f.events.some(event => event.audio?.[0]?.sampleRate === 24000)).toBe(true);
    Object.defineProperty(f.socket, "bufferedAmount", { value: 100_000 }); const count = f.sent.length;
    expect(() => session.sendText("blocked")).toThrow("backpressure"); expect(f.sent).toHaveLength(count);
    f.abort.abort(); expect(f.ended()).toBe(true); expect(() => session.sendAudio("AAA=")).toThrow();
  });
  test(`${protocol}: cancellation, timeout, malformed and sanitized provider errors`, async () => {
    const cancelled = fixture(protocol); cancelled.abort.abort(); await expect(cancelled.pending).rejects.toThrow("cancelled");
    const timed = fixture(protocol, 1); await expect(timed.pending).rejects.toThrow("timed out"); expect(timed.ended()).toBe(true);
    const malformed = fixture(protocol); malformed.emit(protocol === "gemini" ? { setupComplete: true } : { type: "session.updated", session: true }); await expect(malformed.pending).rejects.toThrow("Invalid server frame"); expect(malformed.events).toHaveLength(0);
    const error = fixture(protocol); error.emit(protocol === "gemini" ? { error: { code: 403, message: "private-key" } } : { type: "error", error: { code: "invalid_api_key", message: "private-key" } });
    await expect(error.pending).rejects.toThrow("Authentication failed"); expect(error.errors).toEqual(["Authentication failed"]);
    const invalidAudio = fixture(protocol); invalidAudio.ready(); const session = await invalidAudio.pending;
    invalidAudio.emit(protocol === "gemini" ? { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "invalid!" } }] } } } : { type: "response.output_audio.delta", delta: "invalid!" });
    expect(invalidAudio.ended()).toBe(true); expect(invalidAudio.events).toHaveLength(0); session.close();
  });
}
