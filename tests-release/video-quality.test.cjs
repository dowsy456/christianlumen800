'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function harness() {
  const room = { code: 'owner', connected: true, sessionId: 'owner-session', sharing: true,
    shareId: 'screen1', cameraSharing: true, cameraShareId: 'camera1' };
  const document = { addEventListener() {}, querySelectorAll: () => [] };
  const App = {
    register(_id, initialize) { initialize(); },
    currentCallRoomId: 'test', callSessionId: 'viewer-session', currentUser: { code: 'viewer' },
    callMembersCache: [room], callGetMemberByCode: code => code === 'owner' ? room : null,
    callRuntimeConfig: () => ({}), callPeerMap: new Map(), callWatchedShareCodes: new Set(),
    callViewerPresenceRefs: new Map(), callViewerPresenceSyncToken: 0, callShareViewersCache: new Map(),
    callRemoteVideoStreams: new Map(), callScreenHealthState: new Map(), sanitizeCallRoom: String,
    callSyncScreenAudioPlayback() {}, callSyncScreenPauseTile() {}, callPeerIsCurrent: () => true,
    firebase: { database: { ServerValue: { TIMESTAMP: 123 } } },
    db: { ref: () => ({ set: async () => {}, remove: async () => {},
      onDisconnect: () => ({ remove: async () => {}, cancel: async () => {} }) }) }
  };
  const context = vm.createContext({ ChatApp: App, document, navigator: {}, console, setTimeout, clearTimeout, CSS: { escape: String } });
  for (const name of ['policy', 'media-policy', 'viewers', 'peers']) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../call-modules', name + '.js'), 'utf8'), context);
  }
  App.callApplyScreenZoom = () => {};
  return { App, document };
}

test('prime empty video senders before Watch without attaching a source or changing speech priority', async () => {
  const { App } = harness();
  const sender = track => ({
    track, settings: { encodings: [{}] }, writes: 0,
    getParameters() { return structuredClone(this.settings); },
    async setParameters(settings) { this.settings = structuredClone(settings); this.writes++; }
  });
  const screen = sender(null), camera = sender(null), mic = sender({ id: 'mic' });
  const pc = { __screenTx: { sender: screen }, __cameraTx: { sender: camera }, __audioTx: { sender: mic } };
  await App.callPrimePeerMedia(pc);
  await App.callPrimePeerMedia(pc);
  assert.equal(screen.settings.degradationPreference, 'maintain-resolution');
  assert.equal(camera.settings.degradationPreference, 'balanced');
  for (const video of [screen, camera]) {
    assert.equal(video.track, null);
    assert.equal(video.writes, 1);
    const layer = video.settings.encodings[0];
    assert.equal(layer.scaleResolutionDownBy, 1);
    assert.equal(layer.maxFramerate, 30);
    assert.equal(layer.priority, 'medium');
  }
  assert.equal(mic.settings.encodings[0].priority, 'high');
});

test('a browser rejecting networkPriority still receives the screen resolution preference', async () => {
  const { App } = harness();
  const sender = { track: { id: 'screen' }, getParameters: () => ({ encodings: [{}] }),
    async setParameters(parameters) {
      if (parameters.encodings[0].networkPriority) throw new TypeError('unsupported');
      this.accepted = parameters;
    } };
  await App.callApplySenderBudget(sender, 'video');
  assert.equal(sender.accepted.degradationPreference, 'maintain-resolution');
  assert.equal(sender.accepted.encodings[0].maxFramerate, 30);
});

test('capture orientation changes reapply limits, additional subscribers do not restart capture', async () => {
  const { App } = harness();
  let width = 1920, height = 1080;
  const calls = [];
  const track = { readyState: 'live', getSettings: () => ({ width, height }),
    applyConstraints: async limits => calls.push([limits.width.max, limits.height.max, limits.frameRate.max]) };
  await App.callApplyScreenCaptureBudget(track);
  App.callScreenTrack = track;
  await App.callRebalanceMedia();
  [width, height] = [height, width];
  await App.callRebalanceMedia();
  assert.deepEqual(calls, [[1280, 720, 30], [720, 1280, 30]]);
});

test('a hidden presenter services the latest subscription before background timers and drops stale work on leave', async () => {
  const { App, document } = harness();
  document.hidden = true;
  let runs = 0;
  App.callRebalanceMedia = () => { runs++; };
  App.callScheduleMediaBudget();
  App.callScheduleMediaBudget();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 1);
  App.callScheduleMediaBudget();
  App.callMediaBudgetTask = null;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 1);
});

test('watch, second source and close reach the publisher despite an unacknowledged earlier member write', async () => {
  const { App } = harness();
  const sent = [];
  let settle;
  App.myCallMemberRef = { async update(value) {
    sent.push(structuredClone(value.viewingShares));
    if (sent.length === 1) await new Promise(resolve => { settle = resolve; });
  } };
  App.callWatchedShareCodes.add('owner');
  const drain = App.callSyncViewerPresence();
  await new Promise(resolve => setImmediate(resolve));
  App.callWatchedShareCodes.add('camera:owner');
  void App.callSyncViewerPresence();
  void App.callSyncViewerPresence();
  App.callWatchedShareCodes.delete('owner');
  void App.callSyncViewerPresence();
  assert.deepEqual(sent, [{ owner: 'screen1' }, { owner: 'screen1', 'camera:owner': 'camera1' }, { 'camera:owner': 'camera1' }]);
  settle();
  await drain;
  assert.equal(App.callPublishedViewingSharesSignature, App.callViewingSharesSignature({ 'camera:owner': 'camera1' }));
  assert.deepEqual([...App.callViewerPresenceRefs.keys()], ['camera:owner']);
  assert.equal(sent.length, 3);
});

test('unrelated viewer cleanup cannot delay a new camera, including while a prior call winds down', async () => {
  const { App } = harness();
  let resume;
  const sent = [];
  App.myCallMemberRef = { async update(value) { sent.push(structuredClone(value)); } };
  App.callViewerPresenceRefs.set('old', { ref: { onDisconnect: () => ({
    cancel: () => new Promise(resolve => { resume = resolve; })
  }), remove: async () => {} } });
  const pending = App.callSyncViewerPresence();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof resume, 'function');
  App.callWatchedShareCodes.add('camera:owner');
  void App.callSyncViewerPresence();
  assert.deepEqual(sent.at(-1).viewingShares, { 'camera:owner': 'camera1' });
  const finishOld = resume;
  App.callStopShareViewerObserver();
  App.callSessionId = 'rejoined';
  await App.callSyncViewerPresence();
  assert.equal(sent.at(-1).viewingSharesSessionId, 'rejoined');
  finishOld();
  await pending;
  assert.equal(App.callViewerPresenceRefs.get('camera:owner').sessionId, 'rejoined');
});

test('temporary RTP mute keeps one attached receiver, and camera playback recovers independently', async () => {
  const { App, document } = harness();
  const track = { readyState: 'live', muted: true };
  const stream = { getVideoTracks: () => [track] };
  const code = 'camera:owner';
  const placeholder = {};
  let assignments = 0, media = null;
  const video = { paused: true, set srcObject(next) { assignments++; media = next; }, get srcObject() { return media; },
    async play() { this.paused = false; }, pause() { this.paused = true; } };
  document.querySelectorAll = () => [{ getAttribute: () => code, querySelector: node => node === '.call-view-video' ? video : placeholder }];
  document.querySelector = () => video;
  App.callGetScreenPauseState = () => ({ paused: false });
  App.callWatchedShareCodes.add(code);
  App.callRemoteVideoStreams.set(code, stream);
  for (const muted of [true, false, true, false]) {
    track.muted = muted;
    App.syncShareViewStream();
    assert.equal(video.hidden, muted);
    assert.equal(placeholder.hidden, !muted);
  }
  assert.equal(assignments, 1);
  App.callMenuOpen = true;
  video.pause();
  await App.callCheckScreenHealth();
  assert.equal(video.paused, false);
  assert.equal(video.srcObject, stream);
});
