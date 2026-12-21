# OMP Live

Package: `omp-live`. A provider-neutral voice extension for the main omp TUI. `/voice` keeps the normal composer available and shows a status widget. It does not replace or call omp's built-in `/live` interface.

## Installation

Use omp 19.8.6 and Bun 1.4.4 or newer. Install dependencies in this directory:

```sh
bun install --frozen-lockfile
omp --extension /absolute/path/to/omp-live/index.ts
```

Alternatively use `omp plugin link /absolute/path/to/omp-live` once and start a new session. Do not register both ways. No patched executable, Python bridge, publication or core rebuild is required.

## Configuration

Configuration is read from the launching terminal's environment only. No disk keys or omp OAuth credentials are read. Credentials and native audio are not required to register the extension; configuration is resolved before native audio loads on explicit start.

| Variable | Purpose |
| --- | --- |
| `OMP_LIVE_PROVIDER` | `gemini` (default), `openai`, `azure`, `xai`, `custom`, or a registered adapter ID |
| `OMP_LIVE_API_KEY` | Explicit selected-provider credential |
| `OMP_LIVE_MODEL` | Model or Azure deployment override |
| `OMP_LIVE_VOICE` | Optional provider voice |
| `OMP_LIVE_ENDPOINT` | Custom provider WebSocket endpoint |
| `OMP_LIVE_PROTOCOL` | Required for custom endpoints: `gemini`, `openai`, or `xai`; registered adapters can define another protocol |
| `OMP_LIVE_AUTH` | Custom endpoint authentication: `google-key`, `bearer`, or `api-key` |

Built-in credentials fall back only to the selected provider: `GEMINI_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, or Azure's `AZURE_OPENAI_TOKEN` / `AZURE_OPENAI_API_KEY`. Azure also requires `AZURE_OPENAI_ENDPOINT` and a deployment via `OMP_LIVE_MODEL` or `AZURE_OPENAI_DEPLOYMENT_NAME`. Provider model overrides include `GEMINI_MODEL`, `OPENAI_MODEL`, and `XAI_MODEL`. Model defaults are implementation choices, not proof of account access; set an available model explicitly when needed.

Custom configuration requires an explicit endpoint, protocol, model and `OMP_LIVE_API_KEY`. Secure WebSockets are required except loopback `ws`. Endpoint credentials and secret query parameters are rejected. A compatible endpoint must implement the selected real-time WebSocket protocol; arbitrary REST/chat-completion APIs cannot work without an adapter.

`index.ts` exports `registerVoice`, `registerLiveProvider`, and the neutral adapter types. Register an adapter before starting voice. An adapter supplies PCM16 sample rates, connection/cancellation, normalized events, text/audio/tool-result sends and its resumption capability. Registered IDs use the custom configuration fields above. Loading or registering an adapter must not contact a provider.

## Commands

| Command | Behavior |
| --- | --- |
| `/voice start` | Resolve configuration, connect, then open the default microphone |
| `/voice stop` | Cancel setup and release audio, timers and widget |
| `/voice status` | Show provider/model, connection, mute and coding-request state |
| `/voice mute` | Release microphone, keep session connected |
| `/voice unmute` | Reopen microphone |
| `/voice text <message>` | Send text to the voice conversation |
| `/voice providers` | Explain provider selection without credentials or native audio |

There is no legacy command alias. Normal typed composer input still goes to omp. Voice does not start in subagents, print or RPC mode. Session switching, branching, tree moves, clearing and shutdown stop voice; a cancelled switch still requires an explicit restart.

## Privacy and billing

Starting sends microphone audio, coding system instructions, recent user/assistant history and correlated coding results to the selected provider. History includes at most 12 messages and about 12000 text characters, at most 3000 per message. Images, hidden reasoning and tool logs are excluded; the system prompt is not truncated and may contain private project details. Review project data rules first.

Provider billing applies independently of the omp coding plan. Silence gating and mute do not make a connected session free. Adapter keepalives may incur usage. Set provider budgets, quotas and alerts before use. Stopping cannot undo incurred usage. Credentials are redacted from outgoing text and raw provider errors are not displayed. This extension does not persist audio, transcripts, keys or resume handles; normal omp persistence applies to admitted coding work.

Use headphones. Native audio here has no acoustic echo cancellation, noise suppression or automatic gain control.

## Audio, reliability and delegation

Adapters choose mono PCM16 input/output rates: Gemini uses 16000 Hz input and 24000 Hz output; OpenAI, Azure and xAI use 24000 Hz. Capture converts floating point to clipped little-endian PCM16. Input gating uses RMS 0.008 with a 600 ms tail, a 250 ms bounded queue and idle keepalive callbacks every ten seconds. Provider adapters own keepalive wire behavior.

Playback is bounded to three seconds and paced in at most 20 ms frames. Interruption clears queued/native audio. Realtime adapters track response and audio-item identities, truncate unheard audio at the elapsed playback boundary, and accept a new response without waiting for an interrupted response to finish. Overflow discards the rest of that output turn. Unsupported or malformed PCM stops the call. Transport backpressure pauses sends above 64 KiB and disconnects after a three-second stall.

Transient initial setup failures have at most three retries, delayed 500, 1000 and 2000 ms. Authentication, access, billing and quota failures do not retry. An established conversation resumes only when the adapter supports resumption and a usable handle exists. Gemini supports handle-based resumption; providers without that capability require manual restart. No uncertain text, audio, coding action or tool response is replayed.

The voice model must call `delegate` for coding, filesystem, command and investigation work. One coding request runs at a time, with at most eight queued and 256 remembered IDs. Public custom-message metadata correlates its final assistant text. Mixed typed input fails closed rather than attributing another answer to the delegation. Unacknowledged dispatch after 30 seconds or uncertain delivery fences further coding until restart. Responses are untruncated up to one million text characters; oversized results stay in omp rather than being silently shortened.

Realtime tool requests are admitted only from validated successful final response output, not argument-completion events. Cancelled, failed and incomplete responses cannot authorize coding work.

Provider cancellation, stopping voice or switching sessions does not abort or undo already admitted coding work. Inspect the coding session before requesting an uncertain action again.

Provider failures are reported using finite categories such as authentication, unavailable model, billing, quota and invalid setup. Raw provider text and credentials are never displayed. A generic rejection from an older loaded extension cannot reveal which condition caused it. Restart your omp session after updating the package to load the new diagnostics; do not enable billing or repeatedly reconnect merely to diagnose a rejection.

## Limits and verification

This is not the built-in `/live` full-screen UI. It has no screen sharing, video, browser microphone, device selector, automatic transcript persistence, approval forwarding or cross-process resume. Protocol compatibility and provider capabilities differ; no arbitrary endpoint compatibility or model-access guarantee is made.

```sh
bun test test/
bun run check
```

Offline tests use injected audio/runtime and fake transports. They cover cancellation, lifecycle, provider registration, PCM, bounded playback, reconnects, backpressure and coding correlation. No test should open a microphone or contact a provider. Hardware audio, actual provider/model access, billing, live network behavior and visual TUI rendering remain unverified. No separate lint script is configured.

## License

MIT. See [LICENSE](LICENSE).
