import type { LiveAdapter, ProviderConfig, VoiceConnectOptions, VoiceEvent } from "../ports.ts";
import { category, connectSocket, type SocketFactory, type WireProtocol } from "../transport.ts";
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid server frame");
  return value as Record<string, unknown>;
}
function string(value: unknown, max = 65_536): string {
  if (typeof value !== "string" || !value || value.length > max) throw new Error("Invalid server frame");
  return value;
}
function bool(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error("Invalid server frame");
  return value;
}
function list(value: unknown, max = 256): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error("Invalid server frame");
  return value;
}
function pcm(value: unknown): string {
  const data = string(value, 524_288);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data) || Buffer.from(data, "base64").length % 2) throw new Error("Invalid server frame");
  return data;
}
const tool = { name: "delegate", description: "Ask the omp coding agent to perform coding or tool work. Never repeat an uncertain action.", parameters: { type: "object", properties: { task: { type: "string" } }, required: ["task"] } };
function gemini(config: ProviderConfig, options: VoiceConnectOptions): WireProtocol {
  return {
    setup: { setup: { model: config.model.startsWith("models/") ? config.model : `models/${config.model}`, generationConfig: { responseModalities: ["AUDIO"], ...(config.voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.voice } } } } : {}) }, systemInstruction: { parts: [{ text: options.instructions }] }, tools: [{ functionDeclarations: [tool] }], sessionResumption: options.resumeHandle ? { handle: options.resumeHandle } : {} } },
    decode(value) {
      const wire = object(value), event: VoiceEvent = {};
      if (wire.error !== undefined) throw new Error(category(wire.error));
      if (wire.setupComplete !== undefined) object(wire.setupComplete);
      if (wire.sessionResumptionUpdate !== undefined) { const update = object(wire.sessionResumptionUpdate); event.resume = { resumable: bool(update.resumable) ?? false, ...(update.newHandle === undefined || update.newHandle === "" ? {} : { handle: string(update.newHandle, 4096) }) }; }
      if (wire.goAway !== undefined) { object(wire.goAway); event.goAway = true; }
      if (wire.toolCallCancellation !== undefined) event.cancelledToolCalls = list(object(wire.toolCallCancellation).ids).map(id => string(id));
      if (wire.toolCall !== undefined) event.toolCalls = list(object(wire.toolCall).functionCalls, 32).map(value => { const call = object(value); return { id: string(call.id), name: string(call.name, 256), ...(call.args === undefined ? {} : { args: object(call.args) }) }; });
      if (wire.serverContent !== undefined) {
        const content = object(wire.serverContent); event.interrupted = bool(content.interrupted); event.turnComplete = bool(content.turnComplete);
        if (content.modelTurn !== undefined) event.audio = list(object(content.modelTurn).parts).flatMap(value => {
          const part = object(value); if (part.inlineData === undefined) return [];
          const inline = object(part.inlineData), mime = string(inline.mimeType, 128);
          if (!/^audio\/pcm(?:;rate=24000)?$/.test(mime)) throw new Error("Invalid server frame");
          return [{ data: pcm(inline.data), sampleRate: 24000 }];
        });
      }
      return { ready: wire.setupComplete !== undefined, ...(Object.keys(event).length ? { event } : {}) };
    },
    audio: data => [{ realtimeInput: { audio: { data: pcm(data), mimeType: "audio/pcm;rate=16000" } } }],
    end: () => [{ realtimeInput: { audioStreamEnd: true } }],
    // Gemini has no client truncation operation; end the input activity using its supported envelope.
    interrupt: () => [{ realtimeInput: { audioStreamEnd: true } }],
    keepalive: () => [{ realtimeInput: { audio: { data: Buffer.alloc(640).toString("base64"), mimeType: "audio/pcm;rate=16000" } } }, { realtimeInput: { audioStreamEnd: true } }],
    text: text => [{ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } }],
    result: (id, name, result) => [{ toolResponse: { functionResponses: [{ id, name, response: result }] } }],
  };
}
function realtime(config: ProviderConfig, options: VoiceConnectOptions): WireProtocol {
  const format = { type: "audio/pcm", rate: 24000 }, xai = config.protocol === "xai";
  const settled = new Set<string>(), calls = new Set<string>();
  return {
    setup: { type: "session.update", session: { instructions: options.instructions, tools: [{ type: "function", ...tool }], ...(xai ? { voice: config.voice || "eve", turn_detection: { type: "server_vad", silence_duration_ms: 500 }, audio: { input: { format }, output: { format } } } : { type: "realtime", output_modalities: ["audio"], audio: { input: { format, turn_detection: { type: "server_vad", silence_duration_ms: 500 } }, output: { format, voice: config.voice || "marin" } } }) } },
    decode(value) {
      const wire = object(value), type = string(wire.type, 256);
      if (type === "error") throw new Error(category(wire.error));
      if (type === "session.updated") { object(wire.session); return { ready: true }; }
      if (type === "response.created") return { event: { response: { id: string(object(wire.response).id, 256), phase: "started" } } };
      if (type === "response.output_audio.delta" || (xai && type === "response.audio.delta")) {
        const responseId = string(wire.response_id, 256), itemId = string(wire.item_id, 256);
        if (!Number.isInteger(wire.content_index) || (wire.content_index as number) < 0) throw new Error("Invalid server frame");
        return { event: { audio: [{ data: pcm(wire.delta), sampleRate: 24000, responseId, itemId, contentIndex: wire.content_index as number }] } };
      }
      if (type === "input_audio_buffer.speech_started") return { event: { interrupted: true } };
      if (type === "response.done") {
        const response = object(wire.response), id = string(response.id, 256);
        if (settled.has(id)) return {};
        if (settled.size >= 256) throw new Error("Invalid server frame");
        settled.add(id);
        if (response.status === "failed") throw new Error(category(response.status_details));
        const event: VoiceEvent = { response: { id, phase: "done" }, turnComplete: true };
        if (response.status !== "completed") return { event };
        const validated = list(response.output, 32).flatMap(value => {
          const item = object(value);
          if (item.type !== "function_call" || item.status !== "completed") return [];
          string(item.id, 256);
          return [{ id: string(item.call_id, 256), name: string(item.name, 256), args: object(JSON.parse(string(item.arguments))) }];
        });
        const fresh = validated.filter(call => !calls.has(call.id));
        if (calls.size + fresh.length > 256) throw new Error("Invalid server frame");
        event.toolCalls = fresh.filter(call => { if (calls.has(call.id)) return false; calls.add(call.id); return true; });
        return { event };
      }
      // Argument completion is not action authorization; only successful response.done output is authoritative.
      return {};
    },
    interrupt: value => [
      ...(value.responseId ? [{ type: "response.cancel", response_id: value.responseId }] : []),
      ...value.audio.map(part => ({ type: "conversation.item.truncate", item_id: part.itemId, content_index: part.contentIndex, audio_end_ms: Math.max(0, Math.floor(part.playedMs)) })),
    ],
    audio: data => [{ type: "input_audio_buffer.append", audio: pcm(data) }],
    // Let server VAD commit accepted speech; never clear a pending utterance.
    end: () => [{ type: "input_audio_buffer.append", audio: Buffer.alloc(28_800).toString("base64") }],
    text: text => [{ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } }, { type: "response.create" }],
    result: (id, _name, result) => [{ type: "conversation.item.create", item: { type: "function_call_output", call_id: id, output: JSON.stringify(result) } }, { type: "response.create" }],
  };
}
export function createAdapter(id: string, protocol: ProviderConfig["protocol"], create?: SocketFactory, timeoutMs?: number): LiveAdapter {
  if (!["gemini", "openai", "xai"].includes(protocol)) throw new Error("Unsupported built-in wire protocol");
  return { id, inputRate: protocol === "gemini" ? 16000 : 24000, outputRate: 24000, supportsResumption: protocol === "gemini",
    connect(config, options) {
      if (config.protocol !== protocol) return Promise.reject(new Error("Provider protocol mismatch"));
      if (options.resumeHandle && protocol !== "gemini") return Promise.reject(new Error("Provider does not support resumption"));
      const headers: Record<string, string> = {};
      headers[config.auth === "google-key" ? "x-goog-api-key" : config.auth === "api-key" ? "api-key" : "Authorization"] = config.auth === "bearer" ? `Bearer ${config.apiKey}` : config.apiKey;
      return connectSocket(config.endpoint, headers, options, protocol === "gemini" ? gemini(config, options) : realtime(config, options), create, timeoutMs);
    },
  };
}
