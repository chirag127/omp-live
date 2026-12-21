import type { LiveAdapter, ProviderConfig } from "./ports.ts";
import { createAdapter } from "./adapters/protocols.ts";

const adapters = new Map<string, LiveAdapter>(["gemini", "openai", "azure", "xai"].map(id => [id, createAdapter(id, id === "azure" ? "openai" : id as ProviderConfig["protocol"])]));
export function registerLiveProvider(adapter: LiveAdapter): void {
  if (!/^[a-z][a-z0-9-]*$/.test(adapter.id) || adapter.id === "custom" || adapters.has(adapter.id)) throw new Error("Live provider ID invalid or already registered");
  adapters.set(adapter.id, adapter);
}
function required(value: string | undefined, name: string): string {
  if (!value?.trim()) throw new Error(`${name} is required`);
  return value.trim();
}
function endpoint(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Invalid Live endpoint"); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && loopback)) throw new Error("Live endpoint requires wss or loopback ws");
  if (url.username || url.password || url.hash) throw new Error("Live endpoint must not contain credentials or fragments");
  // Only non-secret routing parameters are accepted. Credentials belong in headers.
  for (const key of url.searchParams.keys()) if (!["model", "api-version"].includes(key)) throw new Error("Live endpoint query must contain routing parameters only");
  return url;
}
export function resolveProvider(env: NodeJS.ProcessEnv): { config: ProviderConfig; adapter: LiveAdapter } {
  const provider = env.OMP_LIVE_PROVIDER?.trim() || "gemini";
  const custom = provider === "custom" || !["gemini", "openai", "azure", "xai"].includes(provider);
  if (!custom && env.OMP_LIVE_ENDPOINT) throw new Error("OMP_LIVE_ENDPOINT is allowed only for custom providers");
  let protocol: ProviderConfig["protocol"], model: string, apiKey: string, url: URL, auth: ProviderConfig["auth"];
  if (custom) {
    const p = required(env.OMP_LIVE_PROTOCOL, "OMP_LIVE_PROTOCOL");
    if (provider === "custom" && !["gemini", "openai", "xai"].includes(p)) throw new Error("OMP_LIVE_PROTOCOL must be gemini, openai, or xai");
    if (provider !== "custom" && !adapters.has(provider)) throw new Error("Unknown Live provider");
    protocol = p;
    model = required(env.OMP_LIVE_MODEL, "OMP_LIVE_MODEL");
    apiKey = required(env.OMP_LIVE_API_KEY, "OMP_LIVE_API_KEY");
    url = endpoint(required(env.OMP_LIVE_ENDPOINT, "OMP_LIVE_ENDPOINT"));
    const chosenAuth = env.OMP_LIVE_AUTH || (protocol === "gemini" ? "google-key" : "bearer");
    if (chosenAuth !== "google-key" && chosenAuth !== "bearer" && chosenAuth !== "api-key") throw new Error("OMP_LIVE_AUTH must be google-key, bearer, or api-key");
    auth = chosenAuth;
  } else if (provider === "azure") {
    protocol = "openai";
    model = required(env.OMP_LIVE_MODEL || env.AZURE_OPENAI_DEPLOYMENT_NAME, "AZURE_OPENAI_DEPLOYMENT_NAME");
    let base: URL;
    try { base = new URL(required(env.AZURE_OPENAI_ENDPOINT, "AZURE_OPENAI_ENDPOINT")); } catch { throw new Error("Invalid Azure endpoint"); }
    if (base.protocol !== "https:" || !/^[a-z0-9-]+\.(openai\.azure\.com|services\.ai\.azure\.com)$/.test(base.hostname) || base.port || base.username || base.password || base.search || base.hash || base.pathname !== "/") throw new Error("Azure endpoint must be an approved Azure resource origin");
    url = new URL(`wss://${base.hostname}/openai/v1/realtime`);
    auth = !env.OMP_LIVE_API_KEY && env.AZURE_OPENAI_TOKEN ? "bearer" : "api-key";
    apiKey = required(env.OMP_LIVE_API_KEY || env.AZURE_OPENAI_TOKEN || env.AZURE_OPENAI_API_KEY, "Azure credential");
  } else {
    protocol = provider as ProviderConfig["protocol"];
    const defaults = {
      gemini: ["gemini-4-live", env.GEMINI_MODEL, env.GEMINI_API_KEY, "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"],
      openai: ["gpt-realtime-2.1", env.OPENAI_MODEL, env.OPENAI_API_KEY, "wss://api.openai.com/v1/realtime"],
      xai: ["grok-voice-latest", env.XAI_MODEL, env.XAI_API_KEY, "wss://api.grok.com/v1/realtime"],
    }[provider as "gemini" | "openai" | "xai"];
    model = env.OMP_LIVE_MODEL || defaults[1] || defaults[0]!;
    apiKey = required(env.OMP_LIVE_API_KEY || defaults[2], `${provider} API key`);
    url = endpoint(defaults[3]!);
    auth = provider === "gemini" ? "google-key" : "bearer";
  }
  if ([...url.searchParams.values()].some(value => value.includes(apiKey))) throw new Error("Credentials cannot appear in endpoint queries");
  if (protocol === "openai" || protocol === "xai") url.searchParams.set("model", model);
  const adapter = provider === "custom" ? createAdapter(provider, protocol) : adapters.get(provider);
  if (!adapter) throw new Error("Unknown Live provider");
  return { config: { provider, protocol, model, apiKey, endpoint: url.href, auth, ...(env.OMP_LIVE_VOICE ? { voice: env.OMP_LIVE_VOICE } : {}) }, adapter };
}
