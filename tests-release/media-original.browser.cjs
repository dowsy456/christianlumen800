"use strict";
// Reject the gallery-size first paint, delayed settings reload, and any
// second request for the already-decoded original. No production traffic.
const {chromium} = require("playwright");
const assert = require("node:assert/strict"), fs = require("node:fs");
const {pathToFileURL} = require("node:url"), path = require("node:path");
const fixture = require("../tests/firebase-mock.js");
const video = fs.readFileSync(path.join(__dirname,"fixtures/video-controls.webm"));

async function check(browser, phone) {
  const context = await browser.newContext(phone ?
    {viewport:{width:390,height:844},hasTouch:true,isMobile:true} : {viewport:{width:1366,height:890}});
  try {
    const requests = [], errors = [];
    await context.addInitScript(fixture);
    let image, release;
    const gate = new Promise(r => {release=r;});
    await context.route(/^https?:/,async route => {
      const url = new URL(route.request().url());
      if (!url.pathname.includes("/objects/")) return route.fulfill({body:"null",contentType:"application/json"});
      const kind = url.pathname.split("/").pop();
      requests.push(kind);
      if (kind === "image") await gate;
      await route.fulfill({contentType:kind === "image" ? "image/png" : "video/webm",
        body:kind === "image" ? image : video, headers:{"access-control-allow-origin":"*","cache-control":"no-store"}});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.resolve(__dirname,"../index.html")).href);
    await page.waitForFunction(()=>document.documentElement.dataset.appReady==="true");
    await page.fill("#login-email","vincenzo.brogna@students.pittstonarea.com");
    await page.click("#btn-go-login"); await page.fill("#login-code","TEST-USER"); await page.click("#btn-login");
    await page.waitForFunction(()=>ChatApp.currentUser?.code === "TEST-USER");
    image = Buffer.from(await page.evaluate(async size => {
      const app = ChatApp;
      await app.openRoom("test",{quiet:true}); app.closeToast(); app.closeMobileDrawers();
      const canvas=document.createElement("canvas");
      canvas.width=128; canvas.height=72;
      const ctx=canvas.getContext("2d");ctx.fillStyle="#c72825";ctx.fillRect(0,0,128,72);
      const uploadPreview=canvas.toDataURL();
      canvas.width=1280;canvas.height=720;ctx.fillStyle="#26a61e";ctx.fillRect(0,0,1280,720);
      const data=canvas.toDataURL();
      const files=["image","video"].map(kind => ({
        kind, fileName:kind === "image" ? "Test.PNG" : "Test.WebM",size:kind === "image" ? data.length : size,
        mimeType:kind === "image" ? "image/png" : "video/webm",uploadPreview,
        provider:"b2-worker-v1",objectKey:"attachments/test/check/"+kind
      }));
      const row=app.appendMessageRow({_key:"original",userCode:"OTHER",createdAt:Date.now(),files});
      row.scrollIntoView();
      app.videoUiConfigCache=null;
      app.getVideoUiConfig=()=>new Promise(()=>{});
      app.getVideoPrefs=()=>new Promise(resolve=>{window.finishPreferences=()=>resolve({volume:0.35});});
      return data.split(",")[1];
    },video.length),"base64");
    const tile = page.locator('[data-msgkey="original"]');
    await tile.locator(".att-video-poster").waitFor();
    assert.deepEqual(requests,[]);
    const photo = tile.locator(".att-media");
    if (phone) await photo.tap(); else await photo.click();
    await page.locator(".media-zoom-surface[aria-busy=true]").waitFor();
    assert.equal(await page.locator(".media-img").isVisible(),false);
    assert.match(await page.locator(".media-img").getAttribute("src"),/\/objects\/attachments\/test\/check\/image$/);
    release();
    await page.waitForFunction(()=>document.querySelector(".media-img")?.naturalWidth===1280);
    await page.locator(".media-img").waitFor({state:"visible"});
    assert.equal(await page.locator(".media-img").evaluate(el=>el.naturalHeight),720);
    assert.deepEqual(requests,["image"]);
    await page.evaluate(()=>ChatApp.closeModal());
    await page.locator("#modal").waitFor({state:"hidden"});
    const card=tile.locator(".att-video-card");
    if (!phone) {
      await card.hover();
      await page.waitForRequest("**/objects/attachments/test/check/video");
      await page.waitForTimeout(120);
    }
    await page.evaluate(()=>{window.clickedAt=performance.now();});
    if (phone) await card.tap(); else await card.click();
    const player=page.locator(".vpu-video");
    await page.waitForFunction(()=>document.querySelector(".vpu-video")?.readyState>=2 && window.finishPreferences);
    assert.equal(await player.getAttribute("poster"),null);
    const dimensions=await player.evaluate(el=>{
      window.emptied=0;el.addEventListener("emptied",()=>emptied++);
      return [el.videoWidth,el.videoHeight,el.paused,Math.round(performance.now()-clickedAt)];
    });
    assert.ok(dimensions[0]>32 && dimensions[1]>18 && dimensions[2],JSON.stringify(dimensions));
    await page.evaluate(()=>finishPreferences());
    await page.waitForFunction(()=>ChatApp.videoPlayerTeardowns.size===1);
    assert.equal(await page.evaluate(()=>emptied),0);
    assert.equal(await page.locator(".vpu .media-volume input").inputValue(),"35");
    assert.deepEqual(requests,["image","video"]);
    await page.evaluate(()=>ChatApp.closeModal());
    assert.equal(await page.evaluate(()=>ChatApp.videoPlayerTeardowns.size),0);
    assert.deepEqual(errors,[]);
    console.log("PASS",phone?"touch":"desktop","1280x720 photo, video dimensions and elapsed ms including input and config",dimensions,"single requests",requests);
  } finally { await context.close(); }
}
(async()=>{
  const browser=await chromium.launch({channel:"chrome"});
  try {await check(browser,false);await check(browser,true);} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
