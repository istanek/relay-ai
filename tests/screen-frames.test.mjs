import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { waitForScreenFrame, captureScreenFrame, ScreenFrameUnavailableError } from '../app/portable/screenFrames.ts';
import { waitForNextScreenFrame, NextScreenFrameTimeoutError } from '../app/screenFrames.ts';

const originalImageCapture = Object.getOwnPropertyDescriptor(globalThis,'ImageCapture');
afterEach(()=>{
  if(originalImageCapture) Object.defineProperty(globalThis,'ImageCapture',originalImageCapture);
  else delete globalThis.ImageCapture;
});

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
  await assert.rejects(waitForScreenFrame(video, stream, controller.signal, 50), error => {
    assert.ok(error instanceof ScreenFrameUnavailableError); assert.match(error.message,/No screen image/); return true;
  });
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});
test('Stop cancels first-frame waiting immediately, and closed sources fail', async () => {
  const { video, stream, track, controller } = fixture();
  const waiting = waitForScreenFrame(video, stream, controller.signal);
  controller.abort(); await assert.rejects(waiting, error => {
    assert.equal(error instanceof ScreenFrameUnavailableError,false); assert.match(error.message,/stopped/); return true;
  });
  track.readyState = 'ended';
  await assert.rejects(waitForScreenFrame(video, stream, new AbortController().signal), error => {
    assert.equal(error instanceof ScreenFrameUnavailableError,false); assert.match(error.message,/closed/); return true;
  });
});

test('live first-frame timeouts are typed and can resume with the same source after unmute or readiness recovery', async () => {
  for(const issue of ['muted','not-ready','zero-width','zero-height']) {
    const {video,stream,track,controller} = fixture();
    track.muted=issue==='muted';
    if(issue==='not-ready') video.readyState=1;
    if(issue==='zero-width') video.videoWidth=0;
    if(issue==='zero-height') video.videoHeight=0;
    await assert.rejects(waitForScreenFrame(video,stream,controller.signal,0),ScreenFrameUnavailableError);
    assert.equal(track.readyState,'live'); assert.equal(controller.signal.aborted,false);
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
    track.muted=false; video.readyState=2; video.videoWidth=640; video.videoHeight=480;
    await waitForScreenFrame(video,stream,controller.signal,50);
  }
});

test('native playback rejection remains fatal rather than a recoverable live-frame gap', async () => {
  const {video,stream,controller}=fixture();
  video.play=async()=>{throw new Error('Capture permission denied');};
  await assert.rejects(waitForScreenFrame(video,stream,controller.signal),error=>{
    assert.equal(error instanceof ScreenFrameUnavailableError,false); assert.match(error.message,/permission denied/); return true;
  });
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

function nextFrameFixture() {
  const result = fixture(), callbacks = new Map(), cancelled = [];
  result.track.muted = false;
  result.video.currentTime = 12;
  result.video.requestVideoFrameCallback = callback => { callbacks.set(1, callback); return 1; };
  result.video.cancelVideoFrameCallback = id => { cancelled.push(id); callbacks.delete(id); };
  return { ...result, callbacks, cancelled };
}

test('on-demand capture waits for a decoded callback instead of an already ready frame', async () => {
  const {video,stream,controller,callbacks,cancelled} = nextFrameFixture();
  let settled = false;
  const waiting = waitForNextScreenFrame(video,stream,controller.signal).then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled,false);
  assert.equal(callbacks.size,1);
  callbacks.get(1)();
  await waiting;
  assert.deepEqual(cancelled,[1]);
  assert.equal(callbacks.size,0);
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

test('on-demand capture cancels its callback and listeners on Stop or timeout', async () => {
  for(const reason of ['abort','timeout']) {
    const {video,stream,controller,callbacks,cancelled} = nextFrameFixture();
    const waiting = waitForNextScreenFrame(video,stream,controller.signal,50);
    const rejected = assert.rejects(waiting,error => {
      assert.equal(error instanceof NextScreenFrameTimeoutError,reason === 'timeout');
      assert.equal(error instanceof ScreenFrameUnavailableError,false);
      assert.match(error.message,reason === 'abort' ? /stopped/ : /No new screen frame/);
      return true;
    });
    await new Promise(resolve => setImmediate(resolve));
    const late = callbacks.get(1);
    assert.equal(typeof late,'function');
    if(reason === 'abort') controller.abort();
    await rejected;
    assert.deepEqual(cancelled,[1]);
    assert.equal(callbacks.size,0);
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
    late(); // A queued browser callback after cancellation cannot resurrect capture.
    assert.deepEqual(cancelled,[1]);
  }
});

test('an ended source cannot satisfy on-demand capture even if a decoded callback is queued', async () => {
  for(const queued of [false,true]) {
    const {video,stream,track,controller,callbacks,cancelled} = nextFrameFixture();
    const rejected = assert.rejects(waitForNextScreenFrame(video,stream,controller.signal,200),error => {
      assert.equal(error instanceof NextScreenFrameTimeoutError,false); assert.equal(error instanceof ScreenFrameUnavailableError,false);
      assert.match(error.message,/closed/); return true;
    });
    await new Promise(resolve => setImmediate(resolve));
    track.readyState = 'ended';
    if(queued) callbacks.get(1)();
    await rejected;
    assert.deepEqual(cancelled,[1]);
    assert.equal(callbacks.size,0);
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

test('live muted and not-ready next frames fail with the recoverable source-unavailable type', async () => {
  for(const issue of ['muted','not-ready','zero-width','zero-height']) for(const callback of [false,true]) {
    const {video,stream,track,controller,callbacks,cancelled} = nextFrameFixture();
    const rejected = assert.rejects(waitForNextScreenFrame(video,stream,controller.signal,50),error => {
      assert.equal(error instanceof NextScreenFrameTimeoutError,false); assert.ok(error instanceof ScreenFrameUnavailableError);
      assert.match(error.message,/not supplying a new image/); return true;
    });
    await new Promise(resolve => setImmediate(resolve));
    if(issue==='muted') track.muted=true;
    if(issue==='not-ready') video.readyState=1;
    if(issue==='zero-width') video.videoWidth=0;
    if(issue==='zero-height') video.videoHeight=0;
    if(callback) callbacks.get(1)();
    await rejected;
    assert.deepEqual(cancelled,[1]); assert.equal(callbacks.size,0);
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

test('unmuting a previously unavailable source does not make its cached ready pixels a new requested frame', async () => {
  const {video,stream,track,controller,callbacks,cancelled}=nextFrameFixture();
  track.muted=true;
  await assert.rejects(waitForNextScreenFrame(video,stream,controller.signal,0),ScreenFrameUnavailableError);
  assert.equal(callbacks.size,0);
  track.muted=false;
  let settled=false;
  const resumed=waitForNextScreenFrame(video,stream,controller.signal,200).then(()=>{settled=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(settled,false); assert.equal(callbacks.size,1);
  callbacks.get(1)(); await resumed;
  assert.deepEqual(cancelled,[1]); assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

test('the on-demand timeout bounds both initial source recovery and waiting for a new decoded frame', async t => {
  const {video,stream,track,controller,callbacks,cancelled}=nextFrameFixture();
  track.muted=true;
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  let settled=false;
  const rejected=assert.rejects(waitForNextScreenFrame(video,stream,controller.signal,100),NextScreenFrameTimeoutError)
    .then(()=>{settled=true;});
  track.muted=false; t.mock.timers.tick(50);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(callbacks.size,1); assert.equal(settled,false);
  t.mock.timers.tick(49); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(settled,false);
  t.mock.timers.tick(1); await rejected;
  assert.deepEqual(cancelled,[1]); assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

test('video time advancing on a muted fallback source cannot satisfy a request with unusable pixels', async () => {
  const {video,stream,track,controller}=nextFrameFixture();
  delete video.requestVideoFrameCallback; delete video.cancelVideoFrameCallback;
  const rejected=assert.rejects(waitForNextScreenFrame(video,stream,controller.signal,50),ScreenFrameUnavailableError);
  await new Promise(resolve=>setImmediate(resolve));
  track.muted=true; video.currentTime+=1;
  await rejected;
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

test('without decoded-frame callbacks on-demand capture still waits for video time to advance', async () => {
  const {video,stream,controller} = nextFrameFixture();
  delete video.requestVideoFrameCallback;
  delete video.cancelVideoFrameCallback;
  let settled = false;
  const waiting = waitForNextScreenFrame(video,stream,controller.signal,200).then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled,false);
  video.currentTime += 1;
  await waiting;
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

function bitmapFixture(width=640,height=480) {
  return {width,height,closed:0,close(){this.closed++;}};
}
function imageCaptureFixture() {
  const fixture=nextFrameFixture(), captures=[];
  globalThis.ImageCapture=class {
    constructor(track){this.track=track;}
    grabFrame(){return new Promise((resolve,reject)=>{captures.push({track:this.track,resolve,reject});});}
  };
  return {...fixture,captures};
}

test('one-shot capture requests fresh bitmaps from the same selected track when the video pixels stay static', async () => {
  const {video,stream,track,controller,captures,callbacks}=imageCaptureFixture();
  delete video.requestVideoFrameCallback; delete video.cancelVideoFrameCallback;
  // A grab uses the live track, not the video element's cached decoded image.
  video.readyState=0; video.videoWidth=0; video.videoHeight=0;
  for(let index=0;index<2;index++) {
    const bitmap=bitmapFixture(), waiting=captureScreenFrame(video,stream,controller.signal);
    assert.equal(captures.length,index+1); assert.equal(captures[index].track,track);
    captures[index].resolve(bitmap);
    assert.equal(await waiting,bitmap); assert.equal(bitmap.closed,0,'the caller owns a successful bitmap');
    bitmap.close();
    assert.equal(bitmap.closed,1); assert.equal(video.currentTime,12); assert.equal(callbacks.size,0);
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

test('absence of ImageCapture uses only the strict decoded-frame fallback and returns null', async () => {
  for(const support of ['missing-constructor','missing-grab']) {
    if(support==='missing-constructor')delete globalThis.ImageCapture;
    else globalThis.ImageCapture=class {};
    const {video,stream,controller,callbacks}=nextFrameFixture();
    let settled=false;
    const waiting=captureScreenFrame(video,stream,controller.signal,200).then(value=>{settled=true;return value;});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,false); assert.equal(callbacks.size,1);
    callbacks.get(1)(); assert.equal(await waiting,null);
    await assert.rejects(captureScreenFrame(video,stream,controller.signal,20),NextScreenFrameTimeoutError);
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

test('ImageCapture constructor and grab failures never fall back to the cached ready video', async () => {
  for(const failure of ['constructor','grab']) {
    const {video,stream,controller,callbacks}=nextFrameFixture();
    globalThis.ImageCapture=class {
      constructor(){if(failure==='constructor')throw new Error('Fixture initialization failed');}
      grabFrame(){return Promise.reject(new Error('Fixture native capture failed'));}
    };
    await assert.rejects(captureScreenFrame(video,stream,controller.signal),ScreenFrameUnavailableError);
    assert.equal(callbacks.size,0); assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

test('one-shot timeout and abort are bounded, remove listeners and close late bitmap delivery', async t => {
  for(const reason of ['timeout','abort']) {
    const {video,stream,controller,captures,callbacks}=imageCaptureFixture();
    const bitmap=bitmapFixture();
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    const rejected=assert.rejects(captureScreenFrame(video,stream,controller.signal,100),error=>{
      assert.equal(error instanceof NextScreenFrameTimeoutError,reason==='timeout');
      assert.equal(error instanceof ScreenFrameUnavailableError,false);
      assert.match(error.message,reason==='abort'?/stopped/:/No new screen frame/); return true;
    });
    assert.equal(captures.length,1);
    if(reason==='abort')controller.abort(); else t.mock.timers.tick(100);
    await rejected;
    assert.equal(callbacks.size,0); assert.equal(getEventListeners(controller.signal,'abort').length,0);
    captures[0].resolve(bitmap); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(bitmap.closed,1); t.mock.timers.reset();
  }
});

test('a delivered bitmap is discarded when the selected track changed, ended, muted or returned invalid dimensions', async () => {
  for(const reason of ['muted','ended','replaced','zero-width','zero-height']) {
    const {video,stream,track,controller,captures}=imageCaptureFixture();
    const bitmap=bitmapFixture(reason==='zero-width'?0:640,reason==='zero-height'?0:480);
    const rejected=assert.rejects(captureScreenFrame(video,stream,controller.signal),error=>{
      assert.equal(error instanceof ScreenFrameUnavailableError,!['ended','replaced'].includes(reason));
      assert.equal(error instanceof NextScreenFrameTimeoutError,false); return true;
    });
    if(reason==='muted')track.muted=true;
    if(reason==='ended')track.readyState='ended';
    if(reason==='replaced')stream.getVideoTracks=()=>[{readyState:'live',muted:false}];
    captures[0].resolve(bitmap); await rejected;
    assert.equal(bitmap.closed,1); assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

test('an already invalid or aborted source never starts an ImageCapture request', async () => {
  for(const reason of ['muted','ended','missing','abort']) {
    const {video,stream,track,controller,captures}=imageCaptureFixture();
    if(reason==='muted')track.muted=true;
    if(reason==='ended')track.readyState='ended';
    if(reason==='missing')stream.getVideoTracks=()=>[];
    if(reason==='abort')controller.abort();
    await assert.rejects(captureScreenFrame(video,stream,controller.signal),error=>{
      assert.equal(error instanceof ScreenFrameUnavailableError,reason==='muted'); return true;
    });
    assert.equal(captures.length,0); assert.equal(getEventListeners(controller.signal,'abort').length,0);
  }
});

test('a hanging grab notices a muted or ended track and closes its later bitmap', async t => {
  for(const reason of ['muted','ended']) {
    const {video,stream,track,controller,captures}=imageCaptureFixture();
    const bitmap=bitmapFixture();
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    const rejected=assert.rejects(captureScreenFrame(video,stream,controller.signal,4000),error=>{
      assert.equal(error instanceof ScreenFrameUnavailableError,reason==='muted');
      assert.equal(error instanceof NextScreenFrameTimeoutError,false); return true;
    });
    if(reason==='muted')track.muted=true; else track.readyState='ended';
    t.mock.timers.tick(50); await rejected;
    captures[0].resolve(bitmap); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(bitmap.closed,1); assert.equal(getEventListeners(controller.signal,'abort').length,0);
    t.mock.timers.reset();
  }
});
