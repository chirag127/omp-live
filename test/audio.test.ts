import { describe, expect, test } from "bun:test";
import { AudioPipe, decodePCM, encodePCM } from "../src/audio.ts";

describe("PCM and audio flow", () => {
  test("clips float capture to signed little endian PCM16 and decodes playback", () => {
    expect([...Buffer.from(encodePCM(new Float32Array([-2, -1, 0, 1, 2, NaN])), "base64")])
      .toEqual([0,128,0,128,0,0,255,127,255,127,0,0]);
    expect([...decodePCM("AID/fwAA")]).toEqual([-1, 32767/32768, 0]);
    expect(() => decodePCM("AA==")).toThrow();
  });
  test("gates silence after a tail, sends sparse silence keepalive, bounds input", () => {
    const sent: unknown[] = [];
    const pipe = new AudioPipe(16000);
    const send = {sendAudio:(value:string)=>sent.push(value),endAudio:()=>sent.push({audioStreamEnd:true}),keepalive:()=>sent.push("keepalive")};
    pipe.capture(new Float32Array(320).fill(0.1), 0);
    pipe.tick(0, send);
    pipe.capture(new Float32Array(320), 500);
    pipe.tick(500, send);
    pipe.capture(new Float32Array(320), 800);
    pipe.tick(800, send);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ audioStreamEnd: true });
    pipe.tick(9000, send);
    expect(sent).toHaveLength(3);
    pipe.tick(10800, send);
    expect(sent).toHaveLength(4);
    for (let i=0;i<100;i++) pipe.capture(new Float32Array(320).fill(.2), 11000);
    expect(pipe.queuedSamples).toBeLessThanOrEqual(4000);
    pipe.clear();
    expect(pipe.queuedSamples).toBe(0);
  });
});
