import { expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { registerVoice } from "../index.ts";
import type { Runtime } from "../src/ports.ts";
import { DELEGATION_TYPE } from "../src/ports.ts";

function extensionFixture() {
  let handler: ((args:string,ctx:ExtensionContext)=>Promise<void>) | undefined;
  const events = new Map<string, (event:unknown,ctx:ExtensionContext)=>void>();
  const widgets: unknown[] = [], notices: string[] = [];
  const sent: { message: { customType: string; details: unknown }; options: unknown }[] = [];
  const connects: Parameters<Runtime["connect"]>[1][] = [], responses: unknown[] = [];
  const timers = new Set<() => void>();
  let closes = 0, opens = 0;
  const runtime: Runtime = {
    connect: async (_key, config) => { connects.push(config); return {bufferedAmount:0,close:()=>{closes++;},sendRealtimeInput:()=>{},sendClientContent:()=>{},sendToolResponse:value=>responses.push(value)}; },
    capture: () => {opens++; return {cancel:()=>{},wait:async()=>({stop:()=>{}})};},
    playback: () => ({write:()=>{},stop:()=>{},end:async()=>{}}), now:()=>0,
  };
  const pi = {
    registerCommand: (name:string, options:{handler:typeof handler}) => { expect(name).toBe("gemini-live"); handler=options.handler; },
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
  registerVoice(pi,async()=>runtime,{GEMINI_API_KEY:"do-not-leak"});
  return {ctx,events,connects,responses,sent,widgets,notices,timers,run:async(args:string,context=ctx)=>handler!(args,context),counts:()=>({closes,opens})};
}

test("registered extension uses widget and public metadata, and ignores unrelated terminal turns",async()=>{
  const f=extensionFixture(); await f.run("start");
  expect(String(f.connects[0].config?.systemInstruction)).toContain("actual coding instructions");
  expect(String(f.connects[0].config?.systemInstruction)).toContain("recent task");
  expect(f.connects[0].model).toBe("gemini-4-live");
  f.connects[0].callbacks.onmessage({toolCall:{functionCalls:[{id:"call-1",name:"delegate",args:{task:"fix the bug"}}]}} as never);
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

test("stop wins against a pending native import",async()=>{
  const gate=Promise.withResolvers<Runtime>(); let run!: (text:string,ctx:ExtensionContext)=>Promise<void>;
  const notices: string[]=[];
  const pi={registerCommand:(_name:string,options:{handler:typeof run})=>{run=options.handler;},on:()=>{}} as unknown as ExtensionAPI;
  const ctx={mode:"tui",hasUI:true,agent:{kind:"main"},sessionManager:{getSessionId:()=>"one"},ui:{notify:(text:string)=>notices.push(text)}} as unknown as ExtensionContext;
  registerVoice(pi,()=>gate.promise,{GEMINI_API_KEY:"secret"});
  const start=run("start",ctx); await run("stop",ctx);
  gate.resolve({connect:()=>{throw new Error("must never connect");}} as unknown as Runtime); await start;
  expect(notices.some(value=>value.includes("could not start"))).toBe(false);
});
