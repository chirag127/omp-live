# omp-gemini-voice

A standalone Gemini Live voice extension for the main omp terminal session. It keeps the normal composer available and shows connection status in a widget. It does not call or replace omp's built-in `/live` implementation.

## Requirements and installation

Use the released omp 19.8.6 and Bun 1.4.4 or newer. The package pins `@google/genai` 3.12.0, `@oh-my-pi/pi-natives` 19.8.6 and the omp extension types at 19.8.6. No reference checkout, patched omp executable, Python bridge or core rebuild is required.

First, install the dependencies in this extension's directory.

```sh
bun install --frozen-lockfile
```

Next, set `GEMINI_API_KEY` in the environment of the terminal that will launch omp. Use your shell's environment or secret manager. Do not put a key in the repository or a command that will be saved to shell history. Existing omp OAuth credentials are not used.

Optionally set `GEMINI_LIVE_MODEL` to a Live model available to your Google account. The default is `gemini-4-live`. Model availability, access and compatibility have not been verified with a provider call. There is no automatic fallback to another model or API version.

Finally, start your existing released omp with the absolute path to the extension.

```sh
omp --extension /absolute/path/to/gemini-voice/index.ts
```

On Windows, use a path such as `C:/path/to/gemini-voice/index.ts`. To register the local package persistently instead of passing the flag each time, run `omp install /absolute/path/to/gemini-voice` and restart omp. Register the package once, not both ways.

No npm publication is assumed by these instructions. Installing this package does not replace your installed omp executable.

## Commands

| Command | Behavior |
| --- | --- |
| `/gemini-live start` | Connect to Google and open the default microphone. Starting an active call again does nothing. |
| `/gemini-live stop` | Cancel connection attempts and release the microphone, speakers, timers and widget. |
| `/gemini-live status` | Show connection state, mute state and whether coding work is pending. |
| `/gemini-live mute` | Release the microphone while keeping the conversation connected. |
| `/gemini-live unmute` | Open the default microphone again. |
| `/gemini-live text <message>` | Send text to the voice conversation, not directly to the coding agent. |

Normal composer input still goes to the coding agent. The separate `omp-live-text` extension can also provide its text overlay; neither package requires the other. Voice starts only on an explicit command in the main TUI session. It does not start in subagents, print mode or RPC mode.

## Privacy and billing

Starting a call sends microphone audio, the current coding system prompt and up to 12 recent user or assistant messages to Google's direct Gemini API. Recent history is limited to about 12000 text characters, with at most 3000 per message. Images, hidden reasoning, tool logs and custom session entries are not included in that history. The coding system prompt itself is not truncated and can contain project instructions or private paths.

Coding delegation sends the requested task to omp, and sends the complete correlated assistant text answer back to Google. It does not forward shell output, tool result logs or background transcripts separately. Review your project's data rules before starting. Avoid speaking secrets. The configured API key is used for authentication and redacted from outgoing text, and raw transport errors are not displayed or logged. The extension does not write audio, transcripts, keys or resumption handles to disk. Normal omp persistence still applies to admitted coding requests and their answers.

Google API billing applies independently of your omp provider plan. Silence gating reduces uploaded silence but does not make a connected session free. While idle or muted, the extension sends a 20 ms silent audio frame and stream-end marker roughly every 10 seconds to keep the Live session active. Those messages can incur usage. Stopping locally cannot undo provider usage already incurred. Check your Google project's current billing, quota and retention settings.

Use headphones. The native capture and playback APIs used here do not provide acoustic echo cancellation, noise suppression or automatic gain control. Speaker output can otherwise be captured as new input.

## Audio and connection behavior

The microphone captures mono 16000 Hz floating-point PCM. The extension clips and converts it to little-endian PCM16. Returned mono PCM16 at 24000 Hz is decoded to floating point and played at 24000 Hz.

Input below an RMS threshold of 0.008 is gated after a 600 ms speech tail. The capture queue holds at most 250 ms and drops old samples rather than accumulating delay. Local speech gating can miss quiet speech and is not a substitute for echo cancellation.

Playback holds at most three seconds and feeds native playback in frames of at most 20 ms without catch-up bursts. An interruption stops native playback and discards queued output. Output that exceeds the playback limit is discarded for the rest of that turn, with a notice. Invalid audio stops the call rather than playing an unsupported format.

Connections use the direct `v1beta` WebSocket endpoint and a 15 second setup timeout. Outgoing audio pauses when the transport has more than 64 KiB buffered. A stall lasting more than three seconds causes a disconnect. Individual outgoing JSON messages are limited to 4.2 MB, and accepted incoming JSON frames to 1 MiB. The transport closes and terminates its owned socket on cancellation, including during setup. It never patches private SDK fields.

Transient drops and GoAway notices can cause at most three retries during one started call, after delays of 500, 1000 and 2000 ms. An established conversation is resumed only with a currently usable server handle. A revoked or absent handle stops the call. Authentication, access, unsupported setup, billing and quota failures do not retry. Raw provider error details are not shown. Text, audio and tool responses that may already have been sent are never replayed.

## Coding delegation and uncertainty

The voice system prompt explicitly requires the `delegate` tool for coding, file changes, commands and investigations. Gemini cannot execute those operations directly through this extension. omp receives a public custom message with the provider call ID and an independent random correlation token. A request is dispatched only when the coding session is idle with no pending messages.

Only one admitted coding delegation is outstanding at a time, with up to eight further requests queued. The extension remembers up to 256 IDs for the lifetime of the call and suppresses repeated or cancelled IDs after resumption. It waits through continuing coding turns, then checks the matching metadata in the terminal `agent_end` snapshot. Only assistant text after that exact marker is returned through one `sendToolResponse` attempt with the original ID and name. Answers from unrelated typed turns are not treated as delegation results.

If other user or custom input enters the delegated turn, the response reports that correlation is uncertain instead of attributing an unrelated answer to the tool. If dispatch is not acknowledged within 30 seconds, or delivery throws, no action is retried and further coding delegation is disabled until voice is restarted. An uncertain tool response is also never resent. Read the coding session before deciding whether any action should be requested again.

Coding answers are returned without truncation up to one million text characters. A larger answer stops voice and stays available in omp rather than being silently shortened. JSON encoding has the separate transport limit above. Hidden reasoning, tool calls and raw tool logs are not an assistant text answer.

Cancellation from Gemini removes queued requests. Already admitted coding work is not aborted, undone or repeated because aborting the main agent could cancel unrelated work. Stopping voice or switching sessions also leaves already admitted coding work under normal omp control. Voice stops before session switches, branches, tree moves, clears and shutdown. If a proposed switch is later cancelled by another extension, voice remains stopped and must be restarted explicitly.

## Differences and supported API limits

This package provides voice conversation, text input to Gemini, mute controls and serialized coding delegation. It does not provide the built-in `/live` full-screen interface, a Python audio bridge, screen sharing, video, a browser microphone, device selection, automatic transcript persistence, approval-dialog forwarding or cross-process resumption. It does not claim feature parity with a patched fork.

The pinned Google SDK supplies the public message types and constants. Its 3.12.0 Live implementation does not wire the declared abort signal into connection setup, and its public session transport does not expose buffered byte counts. The extension therefore uses the documented Live WebSocket protocol with Bun's public WebSocket API for cancellation and backpressure. It does not call `GoogleGenAI.live.connect` or construct undocumented SDK classes. The public `LiveServerMessage` class is used only after validating and selecting incoming fields.

References used for the implementation:

* [Google JavaScript Live API](https://googleapis.github.io/js-genai/release_docs/classes/live.Live.html), [Session](https://googleapis.github.io/js-genai/release_docs/classes/live.Session.html) and [LiveConnectConfig](https://googleapis.github.io/js-genai/release_docs/interfaces/types.LiveConnectConfig.html).
* [Gemini Live WebSocket protocol](https://aistudio.google.com/api-reference/live/bidi-generate-content) and [message schemas and close codes](https://aistudio.google.com/api-reference/live).
* [Bun WebSocket client and teardown](https://bun.sh/docs/runtime/http/websockets).

## Development and verification

```sh
bun test test/
bun run check
```

Tests use fake audio devices, a fake transport and the registered extension API. They exercise PCM conversion, silence and keepalive behavior, cancellation, reconnects, interruption, backpressure, tool correlation, deduplication and uncertain delivery. The type check compiles the extension against published omp 19.8.6 and Google SDK 3.12.0 types. No tests open a microphone or contact a provider. No separate lint command is configured.

Hardware audio, actual model access, provider billing, live network behavior and visual TUI rendering remain unverified. A successful offline test run is not evidence that a particular Google project can access `gemini-4-live`.

## License

MIT. See [LICENSE](LICENSE).
