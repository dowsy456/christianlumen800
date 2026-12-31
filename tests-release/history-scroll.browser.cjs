'use strict';
// Run with node tests-release/history-scroll.browser.cjs. The query fixture
// is local. Touch events here exercise gesture ownership and fling echoes,
// while mobile-history.browser.cjs covers native touch scrolling in Chrome.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const fixture = require('../tests/room-loading-fixture.cjs');

async function check(browser, phone) {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 840 },
    hasTouch: phone, isMobile: phone
  });
  try {
    await context.addInitScript(fixture, { count: 12000, latencyMs: 25 });
    await context.route(/^https?:\/\//, route => route.fulfill({ status: 200, contentType: 'application/json', body: 'null' }));
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(path.resolve(__dirname, '../index.html')).href);
    await page.waitForFunction(() => document.documentElement.dataset.appReady === 'true');
    await page.evaluate(() => {
      const f = __roomLoadFixture;
      for (const id of ['test', 'second']) {
        f.values.memberships['TEST-USER'][id] = { lastSeenMessageKey: f.keyFor(11999), lastSeenCount: 60 };
      }
      for (let i = 11000; i < 12000; i++) {
        const message = f.values.messages.test[f.keyFor(i)];
        if (i % 3 === 0) message.text += '\nA *variable* height message with https://example.org/test'.repeat(4);
        if (i % 5 === 0) message.replyTo = { key: f.keyFor(i + 1), userCode: 'TEST-USER', username: 'Tester', text: 'Reply' };
      }
    });
    await page.fill('#login-email', 'vincenzo.brogna@students.pittstonarea.com');
    await page.click('#btn-go-login');
    await page.fill('#login-code', 'TEST-USER');
    await page.click('#btn-login');
    await page.waitForFunction(() => ChatApp.currentUser?.code === 'TEST-USER' && ChatApp.membershipMap.has('test'));
    await page.evaluate(() => ChatApp.openRoom('test', { quiet: true }));
    await page.waitForFunction(() => !ChatApp.roomEntryScroll && !ChatApp.bulkLoading && !ChatApp.msgInitialTailPending);
    await page.evaluate(() => { ChatApp.closeToast(); ChatApp.closeMobileDrawers(); });
    if (!phone) await page.mouse.move(370, 115);
    await page.waitForTimeout(700);
    const report = await page.evaluate(async phone => {
      const app = ChatApp, f = __roomLoadFixture, host = app.messagesEl;
      const frame = () => new Promise(requestAnimationFrame);
      const check = (condition, detail) => { if (!condition) throw Error(detail); };
      const rows = () => Array.from(app.messagesListEl.children, node => node.dataset.msgkey).filter(Boolean);
      const reads = () => f.traces.filter(t => t.kind === 'once' && t.path === 'messages/test' &&
        (t.query.endAt || t.query.startAt) && (t.query.limitToFirst || t.query.limitToLast));
      const times = [], batches = [], longTasks = [];
      let active = true, previous = performance.now(), maxRows = 0;
      const recordFrame = () => {
        const now = performance.now();
        times.push(now - previous);
        previous = now;
        maxRows = Math.max(maxRows, app.msgElByKey.size, app.messagesListEl.childElementCount);
        if (active) requestAnimationFrame(recordFrame);
      };
      const mount = app.mountMessageFragment;
      app.mountMessageFragment = fragment => { batches.push(fragment.childElementCount); mount(fragment); };
      const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(e => e.duration)));
      observer.observe({ type: 'longtask' });
      requestAnimationFrame(recordFrame);
      const scroll = () => host.dispatchEvent(new Event('scroll'));
      function gesture(older) {
        if (!phone) {
          const key = older ? 'Home' : 'End';
          host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
          host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, repeat: true }));
          host.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
          return;
        }
        const touch = (type, y) => host.dispatchEvent(new TouchEvent(type, {
          bubbles: true, touches: y ? [new Touch({ identifier: 1, target: host, clientX: 140, clientY: y })] : []
        }));
        touch('touchstart', 400);
        touch('touchmove', older ? 480 : 320);
        touch('touchend');
      }
      async function advance(older) {
        const before = rows(), oldEdge = older ? before[0] : before.at(-1);
        const beforeReads = reads().length;
        app.stopChatBottomFollowing();
        app.suppressHistoryAutoLoadUntil = Date.now() + 1000;
        host.scrollTop = older ? 0 : host.scrollHeight;
        scroll();
        const anchor = app.getMessageWindowAnchor();
        const oldY = anchor.row.getBoundingClientRect().top;
        gesture(older);
        check(app.msgLoadingOlder || app.msgLoadingNewer, 'No request at ' + oldEdge);
        const deadline = Date.now() + 7000;
        while (app.msgLoadingOlder || app.msgLoadingNewer) {
          check(Date.now() < deadline, 'History load stalled at ' + oldEdge);
          await frame();
        }
        await frame();
        const after = rows(), newEdge = older ? after[0] : after.at(-1);
        const movement = Number(newEdge.slice(1)) - Number(oldEdge.slice(1));
        check(movement === (older ? -50 : 50), 'Cursor moved ' + movement + ' at ' + oldEdge);
        check(anchor.row.isConnected && Math.abs(oldY - anchor.row.getBoundingClientRect().top) <= 2, 'Lost reading position ' + oldEdge);
        check(after.length <= 150 && after.length === app.msgElByKey.size && after.length === app.renderedMsgKeys.size, 'Unbounded or detached rows');
        check(after.every((key, i) => key === f.keyFor(Number(after[0].slice(1)) + i)), 'Gap or duplicate at ' + oldEdge);
        // Native momentum can hit the newly exposed edge again without
        // a new touch or key. This must not pull another page into the list.
        host.scrollTop = older ? 0 : host.scrollHeight;
        for (let i = 0; i < 4; i++) { scroll(); await frame(); }
        check(reads().length === beforeReads + 1, 'One gesture fetched multiple pages at ' + oldEdge);
        check(!app.msgLoadingOlder && !app.msgLoadingNewer && rows()[0] === after[0], 'Momentum changed the window');
      }
      check(rows().length === 50 && !reads().length, 'Unexpected cold prefetch');
      for (let page = 0; page < 6; page++) await advance(true);
      for (let page = 0; page < 4; page++) await advance(false);
      check(!app.msgHasNewerHistory && rows().at(-1) === f.keyFor(11999), 'A full final page did not resume the live tail');
      check(reads().every(t => t.records <= 51), 'History query exceeded its cursor and page');
      check(f.activeMessageListeners().filter(l => l.path === 'messages/test' && l.query.startAt).length <= 4, 'Page listener leak');
      active = false;
      observer.disconnect();
      app.mountMessageFragment = mount;
      times.sort((a, b) => a - b);
      return { phone, pages: reads().length, maxRows, maxBatch: Math.max(...batches),
        p95FrameMs: Math.round(times[Math.floor(times.length * .95)]), longTasks: longTasks.length };
    }, phone);
    assert.equal(report.pages, 10);
    assert.equal(report.maxRows, 150);
    assert.ok(report.maxBatch > 0 && report.maxBatch <= 12, 'Do not synchronously style all 50 messages');
    console.log(JSON.stringify(report));

    // Sending while reading old history must leave the newer cursor at
    // the last contiguous row, even before the optimistic send is confirmed.
    const edge = await page.evaluate(async () => {
      ChatApp.stopChatBottomFollowing();
      ChatApp.suppressHistoryAutoLoadUntil = Date.now() + 60000;
      ChatApp.messagesEl.scrollTop = 0;
      await ChatApp.loadOlderMessagesPage();
      return ChatApp.messagesListEl.lastElementChild.dataset.msgkey;
    });
    await page.fill('#msg-input', 'Sent while reading older messages');
    await page.click('#btn-send');
    await page.waitForFunction(() => !ChatApp.pendingSendCount && Object.keys(__roomLoadFixture.values.messages.test).length > 12000);
    assert.equal(await page.evaluate(() => ChatApp.messagesListEl.lastElementChild.dataset.msgkey), edge);
    const tail = await page.evaluate(async () => {
      await ChatApp.loadNewerMessagesPage();
      const intermediate = ChatApp.messagesListEl.lastElementChild.dataset.msgkey;
      await ChatApp.loadNewerMessagesPage();
      return [intermediate, ChatApp.messagesListEl.lastElementChild.querySelector('.bubble-text')?.textContent, ChatApp.msgHasNewerHistory];
    });
    assert.deepEqual(tail, ['k00011999', 'Sent while reading older messages', false]);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try { for (const phone of [false, true]) await check(browser, phone); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
