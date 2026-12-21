import { expect, test } from "bun:test";
import type { VoiceConnectOptions, ProviderConfig } from "../src/ports.ts";
const config: ProviderConfig = {provider:"gemini",protocol:"gemini",model:"model",apiKey:"key",endpoint:"wss://example.invalid",auth:"google-key"};
import { VoiceController, recentHistory, terminalFailure } from "../src/controller.ts";
import type { Host, Runtime, LiveSession } from "../src/ports.ts";

export function fixture() {
  let now = 0;
  const timers = new Set<() => void>();
  const connects: VoiceConnectOptions[] = [];
  const responses: unknown[] = [], inputs: unknown[] = [], dispatched: { content: string; details: {callId:string;token:string} }[] = [];
  const widgets: (string|undefined)[] = [], notices: string[] = [];
  const speakers: { writes: Float32Array[]; stopped: boolean }[] = [];
  let cancelled = 0, stopped = 0, closed = 0;
  let captureCallback: Parameters<Runtime["capture"]>[1] | undefined;
  let pendingConnect: ((session: LiveSession) => void) | undefined;
  let deferConnect = false, failResponse = false;
  const session: LiveSession = {
    bufferedAmount: 0,
    sendAudio: value => { inputs.push(value); },
    endAudio: () => { inputs.push({audioStreamEnd:true}); },
    keepalive: () => { inputs.push("keepalive"); },
    sendText: value => { inputs.push(value); },
    sendToolResult: (id, name, result) => { responses.push({id,name,result}); if (failResponse) throw new Error("uncertain"); },
    interrupt: value => { inputs.push(value); },
    close: () => { closed++; },
  };
  const runtime: Runtime = {
    now: () => now,
    adapter: {id:"gemini",inputRate:16000,outputRate:24000,supportsResumption:true, connect: async (_config, params) => {
      connects.push(params);
      if (!deferConnect) return session;
      const deferred = Promise.withResolvers<LiveSession>();
      pendingConnect = deferred.resolve;
      return deferred.promise;
    },
    },
    capture: (_rate, callback) => { captureCallback = callback; return { wait: async () => ({stop: () => {stopped++;}}), cancel: () => {cancelled++;} }; },
    playback: () => { const speaker = {writes: [] as Float32Array[], stopped: false}; speakers.push(speaker); return {write: value => speaker.writes.push(value), stop: () => {speaker.stopped=true;}, end: async () => {speaker.stopped=true;}}; },
  };
  const host: Host = {
    systemPrompt: () => ["Coding system"], history: () => [], idle: () => true,
    dispatch: (content, details) => { dispatched.push({content,details}); },
    widget: value => widgets.push(value), notify: value => notices.push(value),
    every: callback => { timers.add(callback); return callback; }, clear: timer => {timers.delete(timer as () => void);},
  };
  const voice = new VoiceController(runtime, host);
  return {voice, connects, responses, inputs, dispatched, widgets, notices, speakers, timers, host, runtime, session,
    advance: async (ms:number) => {now += ms; for (const callback of [...timers]) callback(); await Promise.resolve(); await Promise.resolve();},
    message: (message: object) => connects.at(-1)!.callbacks.onmessage(message as never),
    close: (code=1006,reason="") => connects.at(-1)!.callbacks.onclose?.({code,reason} as CloseEvent),
    capture: (samples:Float32Array) => captureCallback?.(null,samples),
    counts: () => ({cancelled,stopped,closed}),
    defer: () => {deferConnect=true;}, resolve: () => pendingConnect?.(session), failResponse: () => {failResponse=true;},
  };
}

test("cancels pending connection and closes a late session without audio or timers", async () => {
  const f=fixture(); f.defer(); const starting=f.voice.start(config);
  f.voice.stop(); f.resolve(); await starting;
  expect(f.connects[0].signal?.aborted).toBe(true);
  expect(f.counts().closed).toBe(1); expect(f.timers.size).toBe(0); expect(f.speakers).toHaveLength(0);
});

test("resumes only with a handle, deduplicates calls and never retries an uncertain tool response", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({resume:{resumable:true,handle:"resume"}});
  f.message({toolCalls:[{name:"delegate",id:"a",args:{task:"fix code"}}]});
  const d=f.dispatched[0];
  f.voice.messageStart({role:"custom", customType:"omp-live-delegation",details:d.details});
  f.voice.messageEnd({role:"assistant", content:[{type:"text",text:"complete result"}]});
  f.failResponse(); f.voice.agentEnd(false);
  expect(f.responses).toHaveLength(1);
  await f.advance(1000);
  expect(f.connects.at(-1)?.resumeHandle).toBe("resume");
  f.message({toolCalls:[{name:"delegate",id:"a",args:{task:"fix code"}}]});
  expect(f.dispatched).toHaveLength(1); expect(f.responses).toHaveLength(1);
  f.voice.stop(); expect(f.timers.size).toBe(0);
});

test("unrelated typed input cannot become a delegate result", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({toolCalls:[{name:"delegate",id:"a",args:{task:"fix"}}]});
  f.voice.messageStart({role:"user",content:"unrelated"});
  f.voice.messageEnd({role:"assistant",content:[{type:"text",text:"unrelated answer"}]}); f.voice.agentEnd(false);
  expect(f.responses).toHaveLength(0);
  f.voice.messageStart({role:"custom",customType:"omp-live-delegation",details:f.dispatched[0].details});
  f.voice.messageEnd({role:"assistant",content:[{type:"text",text:"actual answer"}]}); f.voice.agentEnd(false);
  expect(JSON.stringify(f.responses)).toContain("actual answer"); expect(JSON.stringify(f.responses)).not.toContain("unrelated answer");
  f.voice.stop();
});

test("serializes coding requests and excludes mixed user answers", async () => {
  const f = fixture(); await f.voice.start(config);
  f.message({toolCalls:[{id:"a",name:"delegate",args:{task:"first"}},{id:"b",name:"delegate",args:{task:"second"}}]});
  expect(f.dispatched).toHaveLength(1);
  const marker = {role:"custom",customType:"omp-live-delegation",details:f.dispatched[0].details};
  f.voice.messageStart(marker);
  f.voice.messageEnd({role:"assistant",content:[{type:"text",text:"before user"}]});
  f.voice.agentEnd(true, [marker]); expect(f.responses).toHaveLength(0);
  f.voice.messageStart({role:"user",content:"other request"});
  f.voice.messageEnd({role:"assistant",content:[{type:"text",text:"unrelated answer"}]});
  f.voice.agentEnd(false, [marker]);
  expect(JSON.stringify(f.responses)).not.toContain("unrelated answer");
  expect(JSON.stringify(f.responses)).not.toContain("before user");
  expect(JSON.stringify(f.responses)).toContain("cannot be attributed");
  expect(f.dispatched).toHaveLength(2);
  f.voice.stop();
});

test("keeps completed results until resumption but never repeats uncertain sends", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({resume:{resumable:true,handle:"handle"}});
  f.message({toolCalls:[{id:"a",name:"delegate",args:{task:"work"}}]});
  const marker={role:"custom",customType:"omp-live-delegation",details:f.dispatched[0].details};
  f.voice.messageStart(marker); f.close();
  const answer={role:"assistant",content:[{type:"text",text:"full result\n".repeat(5000)}]};
  f.voice.messageEnd(answer);
  f.voice.agentEnd(false,[marker,answer]); expect(f.responses).toHaveLength(0);
  f.voice.agentEnd(false,[marker]); // Duplicate terminal notification cannot erase an unsent result.
  await f.advance(500); expect(f.responses).toHaveLength(1);
  expect(JSON.stringify(f.responses)).toContain("full result\\n".repeat(5000));
  f.voice.stop();
});

test("GoAway resumes with bounded retries and revoked handles stop safely", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({resume:{resumable:true,handle:"handle"}});
  f.message({goAway:true}); await f.advance(500);
  expect(f.connects).toHaveLength(2);
  f.close(); await f.advance(1000); f.close(); await f.advance(2000); f.close();
  expect(f.connects).toHaveLength(4); expect(f.timers.size).toBe(0);
  const g=fixture(); await g.voice.start(config);
  g.message({resume:{resumable:true,handle:"old"}});
  g.message({resume:{resumable:false,handle:""}});
  g.close(); await g.advance(10000); expect(g.connects).toHaveLength(1);
});

test("mute cancels an in-flight microphone open and ignores late callbacks", async () => {
  const f=fixture(); const opening=Promise.withResolvers<{stop():void}>();
  let cancelled=0, lateStopped=0;
  let oldCallback: Parameters<Runtime["capture"]>[1] | undefined;
  f.runtime.capture = (_rate, callback) => { oldCallback=callback; return {wait:()=>opening.promise,cancel:()=>{cancelled++;}}; };
  const start=f.voice.start(config); await Promise.resolve();
  f.voice.mute(true); expect(cancelled).toBe(1);
  oldCallback?.(null,new Float32Array(320).fill(0.2));
  opening.resolve({stop:()=>{lateStopped++;}}); await start; await f.advance(20);
  expect(lateStopped).toBe(1); expect(f.inputs).toEqual([{audioStreamEnd:true}]); f.voice.stop();
});

test("cancellation preserves IDs, waits for admitted work, and suppresses replay", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({toolCalls:[{id:"a",name:"delegate",args:{task:"first"}},{id:"b",name:"delegate",args:{task:"second"}}]});
  f.message({cancelledToolCalls:["a","b","future"]});
  const marker={role:"custom",customType:"omp-live-delegation",details:f.dispatched[0].details};
  f.voice.messageStart(marker); f.voice.agentEnd(false,[marker]);
  f.message({toolCalls:[{id:"future",name:"delegate",args:{task:"never"}}]});
  expect(f.dispatched).toHaveLength(1); expect(f.responses).toHaveLength(0); f.voice.stop();
});

test("an unacknowledged dispatch fences further coding and never retries it", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({toolCalls:[{id:"a",name:"delegate",args:{task:"work"}}]});
  await f.advance(30001);
  f.message({toolCalls:[{id:"b",name:"delegate",args:{task:"more work"}}]});
  expect(f.dispatched).toHaveLength(1); expect(f.responses).toHaveLength(2);
  expect(JSON.stringify(f.responses)).toContain("uncertain"); f.voice.stop();
});

test("backpressure stops stalled audio without replaying samples", async () => {
  const f=fixture(); await f.voice.start(config);
  Object.defineProperty(f.session,"bufferedAmount",{value:100000});
  f.capture(new Float32Array(320).fill(0.2)); await f.advance(20); await f.advance(3001);
  expect(f.inputs).toHaveLength(0); expect(f.voice.running).toBe(false); expect(f.timers.size).toBe(0);
});

for (const reason of ["Authentication failed", "Quota exceeded", "Billing required", "Model unavailable", "Invalid server frame", "Unsupported server message"]) {
  test(`does not reconnect after sanitized terminal failure: ${reason}`, async () => {
    const f = fixture();
    await f.voice.start(config);
    f.message({resume:{resumable:true,handle:"usable-handle"}});
    f.connects[0].callbacks.onerror({message:reason});
    await f.advance(10_000);
    expect(f.connects).toHaveLength(1);
    expect(f.voice.running).toBe(false);
    expect(f.timers.size).toBe(0);
  });
}

test("bounds recent history and excludes tool logs and hidden reasoning", () => {
  const history=recentHistory([{role:"toolResult",content:"secret log"},...Array.from({length:20},(_,i)=>({type:"message",message:{role:i%2?"assistant":"user",content:[{type:"thinking",thinking:"private reasoning"},{type:"text",text:String(i)+"x".repeat(4000)}]}}))]);
  expect(history.length).toBeLessThan(12100); expect(history).not.toContain("secret log"); expect(history).not.toContain("private reasoning");
  expect(terminalFailure(1008,"Session closed due to client inactivity.")).toBe(false);
  expect(terminalFailure(1008,"invalid credentials")).toBe(true);
  expect(terminalFailure(1011,"billing quota exhausted")).toBe(true);
});

test("drops oversized playback turns and can play again after completion", async () => {
  const f=fixture(); await f.voice.start(config);
  const frame={sampleRate:24000,data:Buffer.alloc(80_000).toString("base64")};
  f.message({audio:[frame,frame]}); await f.advance(20);
  expect(f.speakers).toHaveLength(0); expect(f.notices.join()).toContain("three-second");
  f.message({turnComplete:true});
  f.message({audio:[{sampleRate:24000,data:"AAAAAA=="}],turnComplete:true});
  await f.advance(20); expect(f.speakers[0].writes[0]).toHaveLength(2); f.voice.stop();
});

for (const cause of ["interruption", "overflow"] as const) {
  for (const completes of [false, true]) {
    test(`plays resumed audio after ${cause}, with turnComplete=${completes}`, async () => {
      const f = fixture();
      try {
        await f.voice.start(config);
        f.message({resume:{resumable:true,handle:"handle"}});
        if (cause === "interruption") {
          f.message({interrupted:true});
        } else {
          const frame = {sampleRate:24000,data:Buffer.alloc(80_000).toString("base64")};
          f.message({audio:[frame,frame]});
          expect(f.notices.join()).toContain("three-second");
        }
        f.close();
        await f.advance(500);
        expect(f.connects).toHaveLength(2);
        f.message({audio:[{sampleRate:24000,data:"AAAAAA=="}],turnComplete:completes});
        await f.advance(20);
        expect(f.speakers).toHaveLength(1);
        expect(f.speakers[0].writes).toHaveLength(1);
        expect(f.speakers[0].writes[0]).toEqual(new Float32Array(2));
      } finally {
        f.voice.stop();
      }
    });
  }
}

test("retains an existing resumable handle when an update omits the handle", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({resume:{resumable:true,handle:"retained"}});
  f.message({resume:{resumable:true}}); f.close(); await f.advance(500);
  expect(f.connects.at(-1)?.resumeHandle).toBe("retained"); f.voice.stop();
});

test("nonresumable adapters stop rather than replay an established conversation", async () => {
  const f=fixture(); Object.assign(f.runtime.adapter,{supportsResumption:false});
  await f.voice.start(config); f.message({resume:{resumable:true,handle:"ignored"}});
  f.close(); await f.advance(10000);
  expect(f.connects).toHaveLength(1); expect(f.voice.running).toBe(false);
});

test("throwing session teardown still releases microphone and timers", async () => {
  const f=fixture(); await f.voice.start(config);
  f.session.close=()=>{throw new Error("private teardown error");};
  f.voice.stop(); expect(f.counts().stopped).toBe(1); expect(f.timers.size).toBe(0);
  expect(f.notices.join()).not.toContain("private teardown error");
});

for (const reason of ["Authentication failed", "Model unavailable", "Billing failed", "Quota exceeded"]) {
  test(`actionable selected-provider rejection: ${reason}`, async () => {
    const f = fixture(); await f.voice.start(config);
    f.connects[0].callbacks.onerror({ message: reason }); await f.advance(10000);
    expect(f.connects).toHaveLength(1); expect(f.voice.running).toBe(false);
    expect(f.notices.join()).toContain(`gemini: ${reason}`);
    expect(f.notices.join()).toContain("No automatic retry");
  });
}
test("response boundaries isolate old completion and truncate only played audio", async () => {
  const f = fixture(); await f.voice.start({ ...config, protocol: "openai" });
  f.message({ interrupted: true });
  f.message({ response: { id: "first", phase: "started" } });
  const audio = (id: string, item: string) => ({ responseId: id, itemId: item, contentIndex: 0, sampleRate: 24000, data: Buffer.alloc(4800).toString("base64") });
  f.message({ audio: [audio("first", "one"), audio("first", "two")] });
  await f.advance(20); await f.advance(7);
  f.message({ interrupted: true });
  expect(f.inputs.at(-1)).toEqual({ responseId: "first", audio: [{ itemId: "one", contentIndex: 0, playedMs: 7 }, { itemId: "two", contentIndex: 0, playedMs: 0 }] });
  f.message({ response: { id: "next", phase: "started" } });
  f.message({ response: { id: "first", phase: "done" }, turnComplete: true });
  f.message({ audio: [audio("first", "late"), audio("next", "new")] });
  await f.advance(20);
  expect(f.speakers).toHaveLength(2); expect(f.speakers[1].writes).toHaveLength(1);
  f.message({ response: { id: "next", phase: "done" }, turnComplete: true });
  await f.advance(1000); f.message({ interrupted: true });
  expect(f.inputs.at(-1)).toMatchObject({ responseId: undefined });
  f.voice.stop(); expect(f.timers.size).toBe(0);
});
test("overflow truncates unheard items and uncertain interruption never retries", async () => {
  const f = fixture(); await f.voice.start({ ...config, protocol: "openai" });
  f.message({ response: { id: "r", phase: "started" } });
  const part = { responseId: "r", itemId: "item", contentIndex: 0, sampleRate: 24000, data: Buffer.alloc(80000).toString("base64") };
  f.message({ audio: [part, part] });
  expect(f.inputs.at(-1)).toEqual({ responseId: "r", audio: [{ itemId: "item", contentIndex: 0, playedMs: 0 }] });
  f.message({ response: { id: "new", phase: "started" } });
  let attempts = 0; f.session.interrupt = () => { attempts++; throw new Error("secret"); };
  f.message({ interrupted: true }); await f.advance(10000);
  expect(attempts).toBe(1); expect(f.voice.running).toBe(false); expect(f.notices.join()).not.toContain("secret");
});
 test("stop suppresses stale connection callbacks and idempotently releases resources", async () => {
  const f=fixture(); await f.voice.start(config); const old=f.connects[0].callbacks;
  f.voice.stop(); f.voice.stop();
  old.onmessage({toolCalls:[{id:"late",name:"delegate",args:{task:"never"}}]} as never);
  old.onclose?.({code:1006,reason:""} as CloseEvent);
  expect(f.dispatched).toHaveLength(0); expect(f.counts().closed).toBe(1); expect(f.counts().stopped).toBe(1); expect(f.timers.size).toBe(0);
});

test("clears interrupted playback and terminates auth errors without revealing reasons", async () => {
  const f=fixture(); await f.voice.start(config);
  f.message({audio:[{sampleRate:24000,data:Buffer.alloc(4800).toString("base64")}]});
  await f.advance(20); expect(f.speakers[0].writes.length).toBeGreaterThan(0);
  f.message({interrupted:true}); expect(f.speakers[0].stopped).toBe(true);
  f.close(1008,"secret api key and auth failure"); await f.advance(10000);
  expect(f.connects).toHaveLength(1); expect(f.timers.size).toBe(0); expect(f.notices.join()).not.toContain("secret");
});
