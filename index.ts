import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { VoiceController } from "./src/controller.ts";
import { DELEGATION_TYPE, type Runtime } from "./src/ports.ts";
import { nativeRuntime } from "./src/runtime.ts";

export function registerVoice(pi: ExtensionAPI, load: () => Promise<Runtime> = nativeRuntime, env: NodeJS.ProcessEnv = process.env): void {
  let voice: VoiceController | undefined;
  let starting = false;
  let generation = 0;
  let owner: string | undefined;
  const eligible = (ctx: ExtensionContext) => ctx.mode === "tui" && ctx.hasUI && ctx.agent.kind === "main";
  const owns = (ctx: ExtensionContext) => eligible(ctx) && owner === ctx.sessionManager.getSessionId();
  const stop = () => {
    generation++;
    starting = false;
    voice?.stop();
    voice = undefined;
    owner = undefined;
  };
  pi.registerCommand("gemini-live", {
    description: "Standalone Gemini voice: start, stop, status, mute, unmute, text <message>",
    handler: async (args, ctx) => {
      if (!eligible(ctx)) return;
      const match = /^(\S+)?(?:\s+([\s\S]*))?$/.exec(args.trim());
      const command = match?.[1] || "status";
      if (command === "stop") { stop(); return; }
      if (command === "status") { ctx.ui.notify(voice?.status ?? (starting ? "Gemini voice: loading" : "Gemini voice: stopped"), "info"); return; }
      if (command === "mute" || command === "unmute") { voice?.mute(command === "mute"); return; }
      if (command === "text") { if (voice) voice.text(match?.[2] ?? ""); else ctx.ui.notify("Start /gemini-live before sending voice text.", "warning"); return; }
      if (command !== "start") { ctx.ui.notify("Use /gemini-live start|stop|status|mute|unmute|text <message>", "info"); return; }
      if (starting || voice?.running) return;
      if (voice) stop();
      if (!env.GEMINI_API_KEY?.trim()) { ctx.ui.notify("Set GEMINI_API_KEY before starting Gemini voice.", "error"); return; }
      starting = true;
      owner = ctx.sessionManager.getSessionId();
      const token = ++generation;
      ctx.ui.notify("Gemini Live sends microphone audio, the system prompt, recent conversation and coding results to Google. API billing applies. Use headphones. Model access is unverified.", "warning");
      try {
        const runtime = await load();
        if (token !== generation) return;
        voice = new VoiceController(runtime, {
          systemPrompt: () => ctx.getSystemPrompt(),
          history: () => ctx.sessionManager.getBranch(),
          idle: () => ctx.isIdle() && !ctx.hasPendingMessages(),
          dispatch: (content, details) => pi.sendMessage({
            customType: DELEGATION_TYPE, content, details, display: true, attribution: "agent",
          }, { triggerTurn: true, deliverAs: "followUp" }),
          widget: status => ctx.ui.setWidget("omp-gemini-voice", status ? [status, "/gemini-live stop | mute | unmute | text <message>"] : undefined),
          notify: message => ctx.ui.notify(message, "warning"),
          every: (callback, ms) => ctx.setInterval(callback, ms),
          clear: timer => ctx.clearTimer(timer as Timer),
        });
        await voice.start(env.GEMINI_API_KEY, env.GEMINI_LIVE_MODEL || "gemini-4-live");
      } catch {
        if (token === generation) { stop(); ctx.ui.notify("Gemini voice could not start. Check the native audio package and device permissions.", "error"); }
      } finally { if (token === generation) starting = false; }
    },
  });
  pi.on("message_start", (event, ctx) => { if (owns(ctx)) voice?.messageStart(event.message); });
  pi.on("message_end", (event, ctx) => { if (owns(ctx)) voice?.messageEnd(event.message); });
  pi.on("agent_end", (event, ctx) => { if (owns(ctx)) voice?.agentEnd(event.willContinue === true, event.messages); });
  // Stop even if another extension later cancels a switch. Restart is explicit.
  pi.on("session_before_switch", (_event, ctx) => { if (eligible(ctx)) stop(); });
  pi.on("session_switch", (_event, ctx) => { if (eligible(ctx)) stop(); });
  pi.on("session_clear", (_event, ctx) => { if (eligible(ctx)) stop(); });
  pi.on("session_before_branch", (_event, ctx) => { if (eligible(ctx)) stop(); });
  pi.on("session_before_tree", (_event, ctx) => { if (eligible(ctx)) stop(); });
  pi.on("session_shutdown", (_event, ctx) => { if (ctx.agent.kind === "main") stop(); });
}

export default registerVoice;
