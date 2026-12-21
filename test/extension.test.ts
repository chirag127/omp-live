import { expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { registerVoice, registerLiveProvider } from "../index.ts";
import type { Runtime, VoiceConnectOptions, ProviderConfig, LiveAdapter } from "../src/ports.ts";
import { DELEGATION_TYPE } from "../src/ports.ts";

function extensionFixture(env: NodeJS.ProcessEnv = {GEMINI_API_KEY:"do-not-leak"}, custom?: LiveAdapter) {
  let handler: ((args:string,ctx:ExtensionContext)=>Promise<void>) | undefined;
  const events = new Map<string, (event:unknown,ctx:ExtensionContext)=>void>();
  const widgets: unknown[] = [], notices: string[] = [];
  const sent: { message: { customType: string; details: unknown }; options: unknown }[] = [];
  const connects: VoiceConnectOptions[] = [], responses: unknown[] = [];
  const timers = new Set<() => void>();
  let closes = 0, opens = 0;
  const runtime: Runtime = {
    adapter: {id:"gemini",inputRate:16000,outputRate:24000,supportsResumption:true,connect: async (_config, options) => { connects.push(options); return {bufferedAmount:0,close:()=>{closes++;},sendAudio:()=>{},endAudio:()=>{},keepalive:()=>{},interrupt:()=>{},sendText:()=>{},sendToolResult:(id,name,result)=>responses.push({id,name,result})}; }},
    capture: () => {opens++; return {cancel:()=>{},wait:async()=>({stop:()=>{}})};},
    playback: () => ({write:()=>{},stop:()=>{},end:async()=>{}}), now:()=>0,
  };
  const pi = {
    registerCommand: (name:string, options:{handler:typeof handler}) => { expect(name).toBe("voice"); handler=options.handler; },
    on: (event:string, callback:(event:unknown,ctx:ExtensionContext)=>void) => events.set(event,callback),
    sendMessage: (message:{ customType: string; details: unknown }, options:unknown) => sent.push({message,options}),
  } as unknown as ExtensionAPI;
  const ctx = {
    mode:"tui",hasUI:true,agent:{kind:"main"},
    sessionManager:{getSessionId:()=>"main-one",getBranch:()=>[{type:"message",message:{role:"user",content:"recent task"}}]},
    getSystemPrompt:()=>["actual coding instructions"],isIdle:()=>true,hasPendingMessages:()=>false,
    ui:{setWidget:(_key:string,value:unknown)=>widgets.push(value),notify:(value:string)=>notices.push(value)},
    setInterval:(callback:()=>void)=>{timers.add(callback);return callback;},clearTimer:(timer:()=>void)=>timers.delete(timer),
  } as unknown as ExtensionContext;
  registerVoice(pi,async adapter => {
    if (custom) { expect(adapter).toBe(custom); runtime.adapter = adapter; }
    return runtime;
  },env);
  return {ctx,events,connects,responses,sent,widgets,notices,timers,run:async(args:string,context=ctx)=>handler!(args,context),counts:()=>({closes,opens})};
}

test("registered extension uses widget and public metadata, and ignores unrelated terminal turns",async()=>{
  const f=extensionFixture(); await f.run("start");
  expect(String(f.connects[0].instructions)).toContain("actual coding instructions");
  expect(String(f.connects[0].instructions)).toContain("recent task");

  f.connects[0].callbacks.onmessage({toolCalls:[{id:"call-1",name:"delegate",args:{task:"fix the bug"}}]} as never);
  const {message,options}=f.sent[0]; expect(message.customType).toBe(DELEGATION_TYPE); expect(options).toEqual({triggerTurn:true,deliverAs:"followUp"});
  f.events.get("message_start")!({message:{...message,role:"custom"}},f.ctx);
  const answer={role:"assistant",content:[{type:"text",text:"complete result"}]};
  f.events.get("message_end")!({message:answer},f.ctx);
  f.events.get("agent_end")!({messages:[],willContinue:false},f.ctx); expect(f.responses).toHaveLength(0);
  f.events.get("agent_end")!({messages:[{...message,role:"custom"},answer],willContinue:false},f.ctx); expect(f.responses).toHaveLength(1);
  expect(JSON.stringify(f.responses)).toContain("complete result");
  await f.run("stop"); expect(f.timers.size).toBe(0); expect(f.widgets.at(-1)).toBeUndefined();
  expect(f.notices.join()).not.toContain("do-not-leak");
});

test("does not start in subagents or print mode and tears down at session switch",async()=>{
  const f=extensionFixture();
  await f.run("start",{...f.ctx,agent:{...f.ctx.agent,kind:"sub"}});
  await f.run("start",{...f.ctx,mode:"print"} as ExtensionContext);
  expect(f.connects).toHaveLength(0);
  await f.run("start"); await f.run("start"); expect(f.connects).toHaveLength(1);
  f.events.get("session_before_switch")!({},f.ctx);
  expect(f.counts().closes).toBe(1);expect(f.timers.size).toBe(0);
});

test("session shutdown releases the owned call and status preserves the normal composer",async()=>{
  const f=extensionFixture(); await f.run("start"); await f.run("mute"); await f.run("status");
  expect(f.notices.at(-1)).toContain("muted");
  await f.run("unmute"); expect(f.counts().opens).toBe(2);
  f.events.get("session_shutdown")!({},f.ctx);
  expect(f.timers.size).toBe(0); expect(f.counts().closes).toBe(1); expect(f.widgets.at(-1)).toBeUndefined();
});

test("configuration fails before loading audio and providers works without credentials", async () => {
  const f = extensionFixture({OMP_LIVE_PROVIDER:"openai",GEMINI_API_KEY:"wrong-provider-secret"});
  await f.run("providers");
  expect(f.notices.at(-1)).toContain("openai");
  await f.run("start");
  expect(f.connects).toHaveLength(0);
  expect(f.counts().opens).toBe(0);
  expect(f.notices.at(-1)).toContain("configuration is invalid");
  expect(f.notices.join()).not.toContain("wrong-provider-secret");
});

test("registered adapter receives selected configuration and lifecycle closes it", async () => {
  const configs: ProviderConfig[] = [];
  const texts: string[] = [];
  let closed = 0;
  const adapter: LiveAdapter = {
    id:"offline-test",inputRate:24000,outputRate:24000,supportsResumption:false,
    connect: async config => { configs.push(config); return {
      bufferedAmount:0,sendAudio:()=>{},endAudio:()=>{},keepalive:()=>{},interrupt:()=>{},
      sendText:text=>texts.push(text),sendToolResult:()=>{},close:()=>{closed++;},
    }; },
  };
  registerLiveProvider(adapter);
  const f = extensionFixture({OMP_LIVE_PROVIDER:adapter.id,OMP_LIVE_PROTOCOL:"openai",OMP_LIVE_MODEL:"test-model",OMP_LIVE_API_KEY:"private-test-key",OMP_LIVE_ENDPOINT:"ws://localhost:9876/realtime"},adapter);
  await f.run("start"); await f.run("text hello"); await f.run("status");
  expect(configs[0].provider).toBe(adapter.id);
  expect(configs[0].model).toBe("test-model");
  expect(texts).toEqual(["hello"]);
  expect(f.notices.at(-1)).toContain("offline-test/test-model");
  f.events.get("session_clear")!({},f.ctx);
  expect(closed).toBe(1); expect(f.timers.size).toBe(0);
  expect(f.notices.join()).not.toContain("private-test-key");
});

test("stop wins against a pending native import",async()=>{
  const gate=Promise.withResolvers<Runtime>(); let run!: (text:string,ctx:ExtensionContext)=>Promise<void>;
  const notices: string[]=[];
  const pi={registerCommand:(_name:string,options:{handler:typeof run})=>{run=options.handler;},on:()=>{}} as unknown as ExtensionAPI;
  const ctx={mode:"tui",hasUI:true,agent:{kind:"main"},sessionManager:{getSessionId:()=>"one"},ui:{notify:(text:string)=>notices.push(text)}} as unknown as ExtensionContext;
  registerVoice(pi,()=>gate.promise,{GEMINI_API_KEY:"secret"});
  const start=run("start",ctx); await run("stop",ctx);
  gate.resolve({adapter:{connect:()=>{throw new Error("must never connect");}}} as unknown as Runtime); await start;
  expect(notices.some(value=>value.includes("could not start"))).toBe(false);
});
