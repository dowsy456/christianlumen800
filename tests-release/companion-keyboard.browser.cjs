"use strict";
// Real layouts in Chrome and optionally Playwright WebKit. Simulate browser
// keyboard geometry, including a delayed frame with no second resize event.
const {chromium, webkit} = require("playwright");
const {pathToFileURL} = require("node:url");
const path = require("node:path"), assert = require("node:assert/strict");
const fixture = require("../tests/firebase-mock.js");

async function check(browser, phone) {
  const context = await browser.newContext(phone ? {
    viewport:{width:390,height:844}, isMobile:true, hasTouch:true,
    userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"
  } : {viewport:{width:1440,height:900}});
  const errors = [];
  try {
    await context.addInitScript(fixture);
    await context.route(/^https?:/, route => route.fulfill({body:"null", contentType:"application/json"}));
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(pathToFileURL(path.resolve(__dirname, "../index.html")).href);
    await page.waitForFunction(() => document.documentElement.dataset.appReady === "true");
    await page.fill("#login-email","vincenzo.brogna@students.pittstonarea.com");
    await page.click("#btn-go-login");
    await page.fill("#login-code","TEST-USER");
    await page.click("#btn-login");
    await page.waitForFunction(() => ChatApp.currentUser?.code === "TEST-USER");
    await page.evaluate(async () => {
      await ChatApp.openRoom("test",{quiet:true});
      ChatApp.closeToast();
      ChatApp.closeMobileDrawers();
      window.setKeyboard = (height, top, notify = true) => {
        Object.defineProperties(window.visualViewport,{
          height:{configurable:true,value:height}, offsetTop:{configurable:true,value:top},
          pageTop:{configurable:true,value:top}
        });
        if (notify) visualViewport.dispatchEvent(new Event("resize"));
      };
    });
    await page.waitForFunction(() => !ChatApp.bulkLoading);
    const input = page.locator("#msg-input");
    await input.fill("Preserve My Draft");
    if (phone) {
      await page.evaluate(() => {
        const field = document.querySelector("#msg-input");
        field.blur(); field.focus();
        setKeyboard(302,0);
        // The toolbar and the document settle after the first resize.
        setTimeout(() => setKeyboard(406,42,false), 65);
      });
      await page.waitForFunction(() => document.body.dataset.mobileKeyboard === "1" &&
        Math.abs(document.querySelector("#composer").getBoundingClientRect().bottom - 448) <= 1);
      assert.ok(await page.locator("#composer-row").evaluate(el => 448 - el.getBoundingClientRect().bottom <= 8));
      await page.evaluate(() => {document.querySelector("#room-search-input").focus();setKeyboard(362,81);});
      await page.waitForFunction(() => Math.abs(document.querySelector("#composer").getBoundingClientRect().bottom - 443) <= 1);
      await page.keyboard.press("Escape");
      await page.evaluate(() => {document.activeElement.blur(); setKeyboard(844,0);});
      await page.waitForFunction(() => document.body.dataset.mobileKeyboard === "0" &&
        Math.abs(document.querySelector("#composer").getBoundingClientRect().bottom - 844) <= 1);
    }
    await page.evaluate(() => ChatApp.openTimeDisplayModal());
    await page.click("#btn-time-display-chat");
    await page.waitForFunction(() => document.body.dataset.companionChat === "1");
    const panel = page.locator(".chat-main");
    const stock = await panel.evaluate(el => {
      const style = getComputedStyle(el,"::before");
      return [style.backgroundColor,style.backgroundSize,style.backgroundImage.includes("image/webp"),style.pointerEvents];
    });
    assert.equal(stock[0],"rgb(20, 25, 37)");
    assert.match(stock[1],/cover, cover/);
    assert.deepEqual(stock.slice(2),[true,"none"]);
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 900; canvas.height = 600;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#e98731"; ctx.fillRect(0,0,900,600);
      window.bg = {...ChatApp.APP_BG_DEFAULT, dataURL:canvas.toDataURL(), zoom:1.2, x:75,y:25,blur:3,dim:30,saturation:85};
      ChatApp.renderWallpaper(bg);
    });
    await page.waitForFunction(() => !!document.querySelector(".companion-wallpaper img")?.style.width);
    for (const percent of [15,30]) {
      await page.evaluate(({percent,phone}) => {
        ChatApp.activityChatWidth = percent;
        ChatApp.syncActivityChatLayout();
        if (phone) { document.querySelector("#msg-input").focus(); setKeyboard(percent === 15 ? 440 : 512,0); }
      },{percent,phone});
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
      const info = await panel.evaluate(el => {
        const img = el.querySelector(".companion-wallpaper img");
        const b = img.parentNode.getBoundingClientRect(), r = img.getBoundingClientRect();
        return {matches:img.src === bg.dataURL,ratio:r.width/r.height,
          fit:r.width / Math.max(b.width, b.height * 1.5),
          x:r.left - b.left - (b.width - r.width) * .75,
          y:r.top - b.top - (b.height - r.height) * .25,
          filter:img.style.filter,opacity:img.style.opacity,
          fills:Math.abs(b.width - el.clientWidth) < 1 && Math.abs(b.height - el.clientHeight) < 1,
          gap:visualViewport.height - document.querySelector("#composer").getBoundingClientRect().bottom};
      });
      assert.ok(info.matches && info.fills && Math.abs(info.fit-1.2)<.005 && Math.abs(info.ratio-1.5)<.005,JSON.stringify(info));
      assert.ok(Math.abs(info.x)<1 && Math.abs(info.y)<1 && Math.abs(info.gap)<1,JSON.stringify(info));
      assert.equal(info.opacity,"0.7");
      assert.match(info.filter,/blur\(2.5px\)/);
    }
    await page.evaluate(() => { ChatApp.renderWallpaper(ChatApp.APP_BG_DEFAULT); if (document.body.dataset.mobileUi === "1") setKeyboard(844,0); });
    assert.equal(await page.locator(".companion-wallpaper").count(),0);
    await page.click("#activity-chat-close");
    await page.waitForFunction(() => document.body.dataset.companionChat === "0");
    assert.equal(await input.inputValue(),"Preserve My Draft");
    assert.deepEqual(errors,[]);
    console.log("PASS",phone?"phone":"desktop","default and custom companion cover, pan, zoom, dim, keyboard and draft");
  } finally {await context.close();}
}
(async () => {
  const browser = process.env.CHAT_WEBKIT ? await webkit.launch() : await chromium.launch({channel:"chrome"});
  try { await check(browser,false); await check(browser,true); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
