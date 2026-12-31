/* Shared UI with an isolated, six-person room. All signaling stays in memory. */
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { createSharedFirebaseBackend } = require('../tests/shared-firebase-backend.cjs');

(async () => {
  const backend = createSharedFirebaseBackend(7);
  delete backend.values.memberships.P7.test; // stale index
  delete backend.values.roomMembers.test.P6; // older membership without a reverse entry
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true});
  const errors = [];
  const client = async (code, mobile) => {
    const context = await browser.newContext({viewport:mobile ? {width:390,height:844} : {width:1280,height:860}, hasTouch:mobile});
    await backend.bind(context);
    if (!mobile) await context.addInitScript(() => {
      window.chatDesktopOverlay = {version:1, deltaPhotos:true,
        publish:snapshot => window.overlay = structuredClone(snapshot)};
      window.chatDesktopRings = {version:2, publish() {}};
    });
    await context.route(/^https?:\/\//, route=>route.fulfill({contentType:'application/json',
      headers:{'access-control-allow-origin':'*'},body:'null'}));
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on('pageerror', error=>errors.push(error.message));
    await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
    await page.waitForFunction(()=>document.documentElement.dataset.appReady === 'true');
    await page.evaluate(() => {
      const a=ChatApp;
      a.callRequestMicPermission=async()=>new MediaStream();
      a.callRefreshIceServers=async()=>[];
      a.callStartWebRTC=a.callEnsurePeers=()=>{};
      a.callResumeRemoteAudio=async()=>true;
      a.setNotificationLoop=(name,playing)=>{(window.tones ||= {})[name]=playing;};
      a.playNotificationSound=()=>{};
      const original=a.db.ref.bind(a.db);
      a.db.ref=path=>{
        const ref=original(path);
        if(path==='calls/test/members') {
          const on=ref.on;
          ref.on=(event,callback,cancel)=>{
            if (a.callsRoomRef===ref && a.callsRoomCb===callback) {
              window.cancelRoster=()=>{
                ref.off('value',callback);
                cancel({code:'DISCONNECTED'});
              };
            }
            return on(event,callback,cancel);
          };
        }
        return ref;
      };
    });
    await page.fill('#login-email','vincenzo.brogna@students.pittstonarea.com');
    await page.click('#btn-go-login');
    await page.fill('#login-code',code);
    await page.click('#btn-login');
    await page.waitForFunction(code=>ChatApp.currentUser?.code === code && ChatApp.schedulesPeopleLoadedOnce,code);
    await page.evaluate(()=>ChatApp.openRoom('test',{quiet:true}));
    await page.waitForFunction(()=>ChatApp.callMembersReady);
    return page;
  };
  try {
    const owner=await client('P1',false);
    const phone=await client('P2',true);
    const recoverable={sessionId:'recovering', connected:false, disconnectedAt:Date.now()};
    await owner.evaluate(value=>ChatApp.db.ref('calls/test').set({instanceId:'recoverable',members:{P5:value},
      audioPreferences:{P5:{inputVolume:77}}}),recoverable);
    await owner.waitForFunction(()=>ChatApp.callObservedMembersSnapshot?.val()?.P5?.sessionId === 'recovering');
    assert.equal(await owner.locator('#btn-side-call').getAttribute('aria-label'),'Start Call');
    await owner.click('#btn-side-call');
    await owner.waitForFunction(()=>ChatApp.currentCallRoomId==='test' && !ChatApp.callJoinPending);
    await owner.waitForFunction(()=>ChatApp.callGetActiveRings('test').length===5);
    assert.deepEqual(Object.keys(backend.get('calls/test/rings')).sort(),['P2','P3','P4','P5','P6']);
    assert.equal(backend.get('calls/test/audioPreferences/P5/inputVolume'),77);
    assert.equal(backend.get('calls/test/members/P5/sessionId'),'recovering');
    await phone.waitForFunction(()=>window.tones?.Called && document.querySelector('.mobile-incoming-call'));
    await phone.getByRole('button',{name:'Decline',exact:true}).click();
    await owner.waitForFunction(()=>ChatApp.getProfileRingAction('P2')?.label === 'Ring');
    // An earlier cleanup must not cancel a newer manual send still waiting for its reads.
    const sent=await owner.evaluate(async()=>{
      const a=ChatApp, original=a.db.ref.bind(a.db);
      let release, blocked=false;
      const gate=new Promise(resolve=>{release=resolve;});
      a.db.ref=path=>{
        const ref=original(path);
        if (path==='memberships/P2/test') {
          const once=ref.once;
          ref.once=async(...args)=>{blocked=true;await gate;return once(...args);};
        }
        return ref;
      };
      try {
        const sending=a.callRingUser('P2','test');
        for(let i=0;!blocked && i<40;i++) await new Promise(resolve=>setTimeout(resolve,5));
        if(!blocked)throw Error('The Ring request never reached membership checks');
        const stale=a.callStopRing('test','P2','previous-id');
        const label=a.getProfileRingAction('P2').label;
        release();
        return [label,await sending,await stale];
      } finally {release();a.db.ref=original;}
    });
    assert.deepEqual(sent,['Stop Ringing',true,false]);
    await phone.waitForFunction(()=>window.tones?.Called && document.querySelector('.mobile-incoming-call'));
    await phone.getByRole('button',{name:'Answer',exact:true}).click();
    await phone.waitForFunction(()=>ChatApp.currentCallRoomId==='test' && !ChatApp.callJoinPending);
    const roster = async present => owner.waitForFunction(present => {
      const actual=!!document.querySelector('.call-participant[data-usercode="P2"]:not(.is-ringing)');
      return actual===present && window.overlay.members.some(m=>m.code==='P2')===present;
    },present);
    await roster(true);
    const remaining=backend.get('calls/test/rings/P4/id');
    await owner.evaluate(()=>window.cancelRoster());
    await phone.evaluate(()=>ChatApp.leaveCall({quiet:true}));
    await roster(false);
    await owner.evaluate(()=>{
      const button=document.getElementById('btn-side-call');
      const location=button.parentNode;
      button.remove();
      ChatApp.syncCallButton();
      location.append(button);
    });
    await phone.evaluate(()=>ChatApp.joinCall('test'));
    await roster(true);
    assert.equal(backend.get('calls/test/rings/P4/id'),remaining,'joining does not restart the ring');
    assert.equal(backend.get('calls/test/rings/P2'),null);
    assert.deepEqual([...errors,...backend.deliveryErrors],[]);
    console.log('PASS: Start with recoverable membership, five invitations, focused mobile decline, stale stop, manual ring, answer, interrupted observer, leave and rejoin in the open menu and overlay.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
