import { expect, test } from "bun:test";
import { registerLiveProvider, resolveProvider } from "../src/providers.ts";
import { createAdapter } from "../src/adapters/protocols.ts";
import type { LiveAdapter } from "../src/ports.ts";
test("registered providers own their wire protocol and custom authentication is explicit", () => {
  const adapter: LiveAdapter = { id: "independent-wire", inputRate: 16000, outputRate: 24000, supportsResumption: false, connect: async () => { throw new Error("Not invoked by resolution"); } };
  registerLiveProvider(adapter);
  const env = { OMP_LIVE_PROVIDER: adapter.id, OMP_LIVE_PROTOCOL: "vendor-wire-v7", OMP_LIVE_MODEL: "voice", OMP_LIVE_API_KEY: "private-key", OMP_LIVE_ENDPOINT: "wss://fixture.test", OMP_LIVE_AUTH: "api-key" };
  const resolved = resolveProvider(env);
  expect(resolved.adapter).toBe(adapter); expect(resolved.config.protocol).toBe("vendor-wire-v7"); expect(resolved.config.auth).toBe("api-key");
  expect(resolved.config.endpoint).toBe("wss://fixture.test/");
  expect(() => resolveProvider({ ...env, OMP_LIVE_PROVIDER: "custom" })).toThrow("PROTOCOL");
  expect(() => resolveProvider({ ...env, OMP_LIVE_AUTH: "query" })).toThrow("AUTH");
  expect(() => createAdapter("invalid-wire", "vendor-wire-v7")).toThrow("Unsupported");
});
test("built-ins resolve models, auth and isolated endpoints", () => {
  for (const [provider, key, host, rate] of [["gemini", "GEMINI_API_KEY", "generativelanguage.googleapis.com", 16000], ["openai", "OPENAI_API_KEY", "api.openai.com", 24000], ["xai", "XAI_API_KEY", "api.grok.com", 24000]] as const) {
    const { config, adapter } = resolveProvider({ OMP_LIVE_PROVIDER: provider, [key]: "private-key" });
    expect(new URL(config.endpoint).hostname).toBe(host); expect(adapter.inputRate).toBe(rate);
    expect(config.endpoint).not.toContain("private-key"); expect(config.apiKey).toBe("private-key");
    expect(() => resolveProvider({ OMP_LIVE_PROVIDER: provider, [key]: "private-key", OMP_LIVE_ENDPOINT: "wss://evil.test" })).toThrow("custom");
  }
  const azure = resolveProvider({ OMP_LIVE_PROVIDER: "azure", AZURE_OPENAI_ENDPOINT: "https://sample.openai.azure.com", AZURE_OPENAI_DEPLOYMENT_NAME: "voice", AZURE_OPENAI_TOKEN: "token" });
  expect(azure.config.endpoint).toBe("wss://sample.openai.azure.com/openai/v1/realtime?model=voice"); expect(azure.config.auth).toBe("bearer");
});
test("custom endpoints require explicit protocol, model, key and safe URL", () => {
  const env = { OMP_LIVE_PROVIDER: "custom", OMP_LIVE_PROTOCOL: "openai", OMP_LIVE_MODEL: "local", OMP_LIVE_API_KEY: "private-key" };
  for (const url of ["http://localhost", "ws://evil.test", "wss://user:pass@host", "wss://host/#secret", "wss://host/?key=secret", "wss://host/?model=private-key"]) expect(() => resolveProvider({ ...env, OMP_LIVE_ENDPOINT: url })).toThrow();
  expect(resolveProvider({ ...env, OMP_LIVE_ENDPOINT: "ws://127.0.0.1:9000" }).config.auth).toBe("bearer");
  expect(() => resolveProvider({ ...env, OMP_LIVE_ENDPOINT: "wss://host", OMP_LIVE_PROTOCOL: undefined })).toThrow("PROTOCOL");
  expect(() => resolveProvider({ OPENAI_API_KEY: "wrong-provider" })).toThrow();
  expect(() => resolveProvider({ OMP_LIVE_PROVIDER: "azure", AZURE_OPENAI_ENDPOINT: "https://sample.openai.azure.com.evil.test", AZURE_OPENAI_DEPLOYMENT_NAME: "voice", AZURE_OPENAI_API_KEY: "key" })).toThrow();
});
test("registration rejects duplicates and resolves custom registered adapter", () => {
  const adapter = createAdapter("fixture-provider", "openai"); registerLiveProvider(adapter);
  expect(() => registerLiveProvider(adapter)).toThrow();
  expect(resolveProvider({ OMP_LIVE_PROVIDER: "fixture-provider", OMP_LIVE_PROTOCOL: "openai", OMP_LIVE_MODEL: "fixture", OMP_LIVE_API_KEY: "key", OMP_LIVE_ENDPOINT: "wss://fixture.test" }).adapter).toBe(adapter);
});
