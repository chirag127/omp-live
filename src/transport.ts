import { LiveServerMessage, type LiveConnectParameters } from "@google/genai";
import type { LiveSession } from "./ports.ts";

export type Socket = Pick<Bun.WebSocket, "readyState" | "bufferedAmount" | "binaryType" | "send" | "close" | "terminate" | "onopen" | "onmessage" | "onclose" | "onerror">;
export type SocketFactory = (url: string) => Socket;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid server frame");
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) throw new Error("Invalid server frame");
  return value;
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error("Invalid server frame");
  return value;
}

function items(value: unknown, max: number): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new Error("Invalid server frame");
  return value;
}

// Copy only fields used by the extension. Unknown provider metadata and transcripts
// are neither logged nor forwarded to omp. Validate before using SDK message types.
function serverMessage(value: unknown): LiveServerMessage {
  const wire = object(value);
  const message = new LiveServerMessage();
  if (wire.error !== undefined) throw new Error("Invalid server frame");
  if (wire.setupComplete !== undefined) { object(wire.setupComplete); message.setupComplete = {}; }
  if (wire.sessionResumptionUpdate !== undefined) {
    const update = object(wire.sessionResumptionUpdate);
    message.sessionResumptionUpdate = { resumable: optionalBoolean(update.resumable), newHandle: optionalString(update.newHandle, 4096) };
  }
  if (wire.goAway !== undefined) {
    const away = object(wire.goAway);
    message.goAway = { timeLeft: optionalString(away.timeLeft, 64) };
  }
  if (wire.toolCallCancellation !== undefined) {
    const cancellation = object(wire.toolCallCancellation);
    message.toolCallCancellation = { ids: items(cancellation.ids, 256).map(id => {
      if (typeof id !== "string" || !id || id.length > 256) throw new Error("Invalid server frame");
      return id;
    }) };
  }
  if (wire.toolCall !== undefined) {
    const tool = object(wire.toolCall);
    message.toolCall = { functionCalls: items(tool.functionCalls, 32).map(value => {
      const call = object(value);
      const args = call.args === undefined ? undefined : object(call.args);
      return { id: optionalString(call.id, 256), name: optionalString(call.name, 256), args: args ? { task: args.task } : undefined };
    }) };
  }
  if (wire.serverContent !== undefined) {
    const content = object(wire.serverContent);
    message.serverContent = { interrupted: optionalBoolean(content.interrupted), turnComplete: optionalBoolean(content.turnComplete) };
    if (content.modelTurn !== undefined) {
      const turn = object(content.modelTurn);
      message.serverContent.modelTurn = { parts: items(turn.parts, 256).map(value => {
        const part = object(value);
        if (part.inlineData === undefined) return {};
        const inline = object(part.inlineData);
        return { inlineData: { mimeType: optionalString(inline.mimeType, 128), data: optionalString(inline.data, 128_000) } };
      }) };
    }
  }
  return message;
}

/** The SDK's Live connection exposes neither cancellation nor bufferedAmount.
 * Use the documented v1beta wire protocol, with the SDK's public message types. */
export function connectLive(key: string, params: LiveConnectParameters, create: SocketFactory = url => new WebSocket(url) as Bun.WebSocket, timeoutMs = 15_000): Promise<LiveSession> {
  const signal = params.config?.abortSignal;
  if (signal?.aborted) return Promise.reject(new Error("Connection cancelled"));
  const result = Promise.withResolvers<LiveSession>();
  let socket: Socket;
  try {
    socket = create(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(key)}`);
  } catch { return Promise.reject(new Error("Connection unavailable")); }
  socket.binaryType = "arraybuffer";
  let ready = false, ended = false;
  const timer = setTimeout(() => finish("Connection timed out"), timeoutMs);
  const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
  const finish = (reason: string) => {
    if (ended) return;
    ended = true;
    cleanup();
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.terminate();
    result.reject(new Error(reason));
  };
  const abort = () => finish("Connection cancelled");
  signal?.addEventListener("abort", abort, { once: true });
  const send = (value: object) => {
    if (ended || socket.readyState !== 1) throw new Error("Connection unavailable");
    const data = JSON.stringify(value);
    if (Buffer.byteLength(data) > 4_200_000 || socket.bufferedAmount > 65_536) throw new Error("Connection backpressure");
    socket.send(data);
  };
  const session: LiveSession = {
    get bufferedAmount() { return socket.bufferedAmount; },
    sendRealtimeInput: value => { if (!ready) throw new Error("Setup incomplete"); send({ realtimeInput: value }); },
    sendClientContent: value => { if (!ready) throw new Error("Setup incomplete"); send({ clientContent: value }); },
    sendToolResponse: value => { if (!ready) throw new Error("Setup incomplete"); send({ toolResponse: value }); },
    close: () => {
      if (ended) return;
      // Send a clean close frame, then terminate locally so teardown never waits on the peer.
      try { socket.close(1000); } finally { finish("Connection closed"); }
    },
  };
  socket.onopen = () => {
    if (ended) return;
    const config = params.config;
    try {
      send({ setup: {
        model: params.model.startsWith("models/") ? params.model : `models/${params.model}`,
        generationConfig: { responseModalities: config?.responseModalities },
        systemInstruction: typeof config?.systemInstruction === "string"
          ? { parts: [{ text: config.systemInstruction }] } : config?.systemInstruction,
        tools: config?.tools,
        sessionResumption: config?.sessionResumption,
      } });
    } catch { finish("Setup failed"); }
  };
  socket.onmessage = event => {
    if (ended) return;
    let message: LiveServerMessage;
    try {
      const raw = typeof event.data === "string" ? event.data
        : event.data instanceof ArrayBuffer ? Buffer.from(event.data).toString("utf8") : "";
      if (!raw || Buffer.byteLength(raw) > 1_048_576) throw new Error("Invalid frame");
      message = serverMessage(JSON.parse(raw));
    } catch {
      params.callbacks.onclose?.({ code: 1007, reason: "Invalid server frame" } as CloseEvent);
      finish("Invalid server frame"); return;
    }
    if (message.setupComplete && !ready) {
      ready = true;
      clearTimeout(timer);
      result.resolve(session);
    }
    try { params.callbacks.onmessage(message); }
    catch {
      params.callbacks.onclose?.({ code: 1007, reason: "Unsupported server message" } as CloseEvent);
      finish("Unsupported server message");
    }
  };
  socket.onclose = event => {
    if (ended) return;
    // Raw error text is consumed only by the controller's local classification.
    params.callbacks.onclose?.(event);
    finish("Connection closed");
  };
  socket.onerror = event => {
    if (ended) return;
    // Use details only for local auth/quota classification, never for logs or UI.
    const message = "message" in event && typeof event.message === "string" ? event.message : "Connection unavailable";
    params.callbacks.onerror?.({ message } as ErrorEvent);
    finish("Connection unavailable");
  };
  if (signal?.aborted) abort();
  return result.promise;
}
