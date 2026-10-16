import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForScreenFrame } from '../app/portable/screenFrames.ts';

const fixture = () => {
  const track = { readyState: 'live', muted: true };
  const video = { videoWidth: 640, videoHeight: 480, readyState: 2, play: async () => {} };
  return { track, video, stream: { getVideoTracks: () => [track] }, controller: new AbortController() };
};
test('resolved video playback waits through an initially muted capture track', async () => {
  const { track, video, stream, controller } = fixture();
  let ready = false;
  const waiting = waitForScreenFrame(video, stream, controller.signal, 1000).then(() => { ready = true; });
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(ready, false);
  track.muted = false;
  await waiting; assert.equal(ready, true);
});
test('unresolved native playback times out instead of keeping the picker stuck', async () => {
  const { video, stream, controller } = fixture();
  video.play = () => new Promise(() => {});
  await assert.rejects(waitForScreenFrame(video, stream, controller.signal, 50), /No screen image/);
});
test('Stop cancels first-frame waiting immediately, and closed sources fail', async () => {
  const { video, stream, track, controller } = fixture();
  const waiting = waitForScreenFrame(video, stream, controller.signal);
  controller.abort(); await assert.rejects(waiting, /stopped/);
  track.readyState = 'ended';
  await assert.rejects(waitForScreenFrame(video, stream, new AbortController().signal), /closed/);
});
