import type { LiveSession, VoiceConnectOptions, VoiceEvent, VoiceInterruption } from "./ports.ts";

export type Socket = Pick<Bun.WebSocket, "readyState" | "bufferedAmount" | "binaryType" | "send" | "close" | "terminate" | "ping" | "onopen" | "onmessage" | "onclose" | "onerror">;
export type SocketFactory = (url: string, headers: Record<string, string>) => Socket;
export interface DecodedFrame { ready?: boolean; event?: VoiceEvent }
// Bun supports header options; the DOM constructor declaration omits this public extension.
const HeaderWebSocket = WebSocket as unknown as { new(url: string, options: { headers: Record<string, string> }): Bun.WebSocket };
export interface WireProtocol {
  setup: object;
  decode(value: unknown): DecodedFrame;
  audio(data: string): object[];
  end(): object[];
  keepalive?(): object[];
  interrupt(value: VoiceInterruption): object[];
  text(text: string): object[];
  result(id: string, name: string, result: Record<string, unknown>): object[];
}
export function category(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (/billing|payment|credit|insufficient_quota/i.test(text)) return "Billing failed";
  if (/model.*(?:not.found|unavailable|unsupported|not.supported)|model_not_found|invalid_model/i.test(text)) return "Model unavailable";
  if (/401|403|unauthenticated|permission_denied|invalid_api_key/i.test(text)) return "Authentication failed";
  if (/429|resource_exhausted|rate_limit|quota/i.test(text)) return "Quota exceeded";
  return "Provider connection failed";
}
export function connectSocket(url: string, headers: Record<string, string>, options: VoiceConnectOptions, wire: WireProtocol, create: SocketFactory = (address, auth) => new HeaderWebSocket(address, { headers: auth }), timeoutMs = 15_000): Promise<LiveSession> {
  if (options.signal.aborted) return Promise.reject(new Error("Connection cancelled"));
  let socket: Socket;
  try { socket = create(url, headers); } catch { return Promise.reject(new Error("Connection unavailable")); }
  const deferred = Promise.withResolvers<LiveSession>();
  let ready = false, ended = false;
  socket.binaryType = "arraybuffer";
  const timer = setTimeout(() => fail("Connection timed out"), timeoutMs);
  function finish(reason: string) {
    if (ended) return;
    ended = true; clearTimeout(timer); options.signal.removeEventListener("abort", abort);
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.terminate(); deferred.reject(new Error(reason));
  }
  function fail(reason: string) {
    if (ended) return;
    finish(reason);
    options.callbacks.onerror({ message: reason });
  }
  function abort() { finish("Connection cancelled"); }
  options.signal.addEventListener("abort", abort, { once: true });
  function send(values: object[]) {
    if (ended || socket.readyState !== 1) throw new Error("Connection unavailable");
    const frames = values.map(value => JSON.stringify(value));
    if (frames.some(data => Buffer.byteLength(data) > 1_048_576) || socket.bufferedAmount > 65_536) throw new Error("Connection backpressure");
    for (const frame of frames) socket.send(frame);
  }
  const session: LiveSession = {
    get bufferedAmount() { return socket.bufferedAmount; },
    interrupt: value => send(wire.interrupt(value)),
    sendAudio: data => send(wire.audio(data)), endAudio: () => send(wire.end()),
    sendText: text => send(wire.text(text)), sendToolResult: (id, name, result) => send(wire.result(id, name, result)),
    keepalive: () => { if (ended || socket.readyState !== 1) throw new Error("Connection unavailable"); if (wire.keepalive) send(wire.keepalive()); else socket.ping(); },
    close: () => { if (!ended) { try { socket.close(1000); } finally { finish("Connection closed"); } } },
  };
  socket.onopen = () => { try { send([wire.setup]); } catch { fail("Setup failed"); } };
  socket.onmessage = message => {
    if (ended) return;
    let decoded: DecodedFrame;
    try {
      const data = typeof message.data === "string" ? message.data : message.data instanceof ArrayBuffer ? Buffer.from(message.data).toString("utf8") : "";
      if (!data || Buffer.byteLength(data) > 1_048_576) throw new Error("Invalid server frame");
      decoded = wire.decode(JSON.parse(data));
    } catch (error) {
      const safe = error instanceof Error && ["Authentication failed", "Model unavailable", "Billing failed", "Quota exceeded", "Provider connection failed"].includes(error.message) ? error.message : "Invalid server frame";
      fail(safe); return;
    }
    if (decoded.ready && !ready) { ready = true; clearTimeout(timer); deferred.resolve(session); }
    if (decoded.event) {
      if (!ready) { fail("Server event before setup"); return; }
      try { options.callbacks.onmessage(decoded.event); } catch { fail("Unsupported server message"); }
    }
  };
  socket.onerror = event => fail(category("message" in event ? event.message : undefined));
  socket.onclose = event => { if (!ended) { const reason = event.reason ? category(event.reason) : "Connection closed"; finish(reason); options.callbacks.onclose({ code: event.code, reason }); } };
  if (options.signal.aborted) abort();
  return deferred.promise;
}
