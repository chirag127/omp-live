import { expect, test } from "bun:test";
import { connectLive, type Socket } from "../src/transport.ts";
import type { LiveConnectParameters } from "@google/genai";

function socketFixture() {
  const sent: object[] = [];
  let terminated = false;
  const socket: Socket = {
    readyState: 1, bufferedAmount: 0, binaryType: "arraybuffer",
    onopen: null, onmessage: null, onclose: null, onerror: null,
    send: data => { sent.push(JSON.parse(String(data))); },
    close: () => {}, terminate: () => { terminated = true; },
  };
  const emit = (data: object) => socket.onmessage?.call(socket as Bun.WebSocket, { data: JSON.stringify(data) } as MessageEvent);
  return {socket, sent, emit, ended: () => terminated};
}

const params = (signal?: AbortSignal): LiveConnectParameters => ({
  model: "gemini-4-live", config: { abortSignal: signal, systemInstruction: "delegate coding", sessionResumption: {} }, callbacks: { onmessage: () => {} },
});

test("sends documented setup and tool envelope; abort releases an established socket", async () => {
  const f = socketFixture(), abort = new AbortController();
  const connecting = connectLive("unit-secret", params(abort.signal), () => f.socket);
  f.socket.onopen?.call(f.socket as Bun.WebSocket, {} as Event);
  expect(f.sent[0]).toEqual({setup:{model:"models/gemini-4-live",generationConfig:{},systemInstruction:{parts:[{text:"delegate coding"}]},sessionResumption:{}}});
  f.emit({setupComplete:{}});
  const session = await connecting;
  session.sendToolResponse({functionResponses:[{id:"exact-id",name:"delegate",response:{result:"all of it"}}]});
  expect(f.sent[1]).toEqual({toolResponse:{functionResponses:[{id:"exact-id",name:"delegate",response:{result:"all of it"}}]}});
  abort.abort(); expect(f.ended()).toBe(true);
  expect(() => session.sendRealtimeInput({audioStreamEnd:true})).toThrow();
});

test("cancels during handshake, bounds setup wait and suppresses raw transport errors", async () => {
  const f = socketFixture(), abort = new AbortController();
  const pending = connectLive("secret", params(abort.signal), () => f.socket);
  abort.abort(); await expect(pending).rejects.toThrow("cancelled"); expect(f.ended()).toBe(true);
  const timeout = socketFixture();
  await expect(connectLive("secret", params(), () => timeout.socket, 1)).rejects.toThrow("timed out");
  expect(timeout.ended()).toBe(true);
});

test("keeps handshake auth details local and returns a sanitized failure", async () => {
  const f = socketFixture(); const options = params(); let classified = "";
  options.callbacks.onerror = event => { classified = event.message; };
  const pending = connectLive("private-credential", options, () => f.socket);
  f.socket.onerror?.call(f.socket as Bun.WebSocket, {message:"403 forbidden private-credential"} as ErrorEvent);
  await expect(pending).rejects.toThrow("Connection unavailable");
  expect(classified).toContain("403"); expect(f.ended()).toBe(true);
});

test("rejects sends under backpressure without adding another frame", async () => {
  const f = socketFixture();
  const pending = connectLive("secret", params(), () => f.socket);
  f.emit({setupComplete:{}}); const session = await pending;
  Object.defineProperty(f.socket,"bufferedAmount",{value:100_000});
  expect(() => session.sendClientContent({turns:[],turnComplete:true})).toThrow("backpressure");
  expect(f.sent).toHaveLength(0); session.close(); expect(f.ended()).toBe(true);
});

test("rejects invalid nested server payloads before setup or callbacks", async () => {
  for (const data of [{setupComplete:true},{toolCall:{functionCalls:"bad"}},{sessionResumptionUpdate:{resumable:"true"}},{serverContent:{interrupted:"false"}}]) {
    const f=socketFixture(); const options=params(); let delivered=false;
    options.callbacks.onmessage=()=>{delivered=true;};
    const pending=connectLive("secret",options,()=>f.socket);
    f.emit(data); await expect(pending).rejects.toThrow("Invalid server frame");
    expect(delivered).toBe(false); expect(f.ended()).toBe(true);
  }
});

test("malformed input closes the socket and does not forward arbitrary provider data", async () => {
  const f = socketFixture(); const messages: unknown[] = [];
  const options = params(); options.callbacks.onmessage = value => messages.push(value);
  const pending = connectLive("secret", options, () => f.socket);
  f.socket.onmessage?.call(f.socket as Bun.WebSocket, {data:"bad JSON secret"} as MessageEvent);
  await expect(pending).rejects.toThrow("Invalid server frame");
  expect(messages).toHaveLength(0); expect(f.ended()).toBe(true);
});
