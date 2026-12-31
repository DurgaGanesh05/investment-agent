// Run explicitly against both production builds. All requests are fulfilled from memory or local files.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { demo } from "./peerFixtures.js";

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH,args:["--disable-background-networking"]});
const out = "../artifacts/stage-8-9a/peers";
try {
  await mkdir(out,{recursive:true});
  for (const [width,height] of [[1280,800],[390,844],[320,568]]) {
    for (const enabled of [false,true]) {
      const root = enabled ? process.argv[2] : "dist";
      const p = await browser.newPage({viewport:{width,height},hasTouch:width<500,serviceWorkers:"block",
        reducedMotion:width===320?"reduce":"no-preference"});
      p.setDefaultTimeout(4000);
      let type = "CORPORATE", scenario = "ok", comparisons = 0, research = 0, submits = 0;
      const errors = [];
      p.on("pageerror",e => errors.push(e.message));
      const origin = "http://127.0.0.1:49100";
      await p.route("**/*",async route => {
        const req = route.request(), u = new URL(req.url());
        const headers = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"content-type"};
        if (req.method() === "OPTIONS") return route.fulfill({status:204,headers});
        if (req.method() === "POST" && u.pathname === "/research") {
          research++;
          return route.fulfill({json:demo(type).report,headers});
        }
        if (req.method() === "POST" && u.pathname === "/peer-comparison") {
          comparisons++;
          const body = req.postDataJSON();
          const {data,body:expected} = demo(type,scenario==="unknown",body.peers);
          assert.deepEqual(body,expected);
          if (scenario === "pending") return; // the client must abort
          if (scenario === "limit") return route.fulfill({status:429,headers,json:{code:"API_RATE_LIMIT_EXCEEDED",retryAfterSeconds:7}});
          if (scenario === "long") data.peers[0].identity.name = "Example ".repeat(12) + "Industries";
          return route.fulfill({json:data,headers});
        }
        if (u.origin === origin && req.method() === "GET" && /^(\/|\/(assets|fonts|art)\/[\w.-]+|\/favicon.svg)$/.test(u.pathname))
          return route.fulfill({path:path.join(root,u.pathname==="/"?"index.html":u.pathname)});
        errors.push(req.method()+" "+u.pathname);
        return route.abort();
      });
      const fit = async () => assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      const go = async id => {
        if (await p.locator("#report-jump").isVisible()) await p.selectOption("#report-jump",id);
        else await p.locator(".report-nav button").filter({hasText:await p.locator("#"+id).textContent()}).click();
        await p.waitForFunction(id=>document.activeElement.id===id || document.activeElement.id==="report-jump",id);
      };
      const analyze = async () => {
        await p.fill("#research-company","Example");
        await p.press("#research-company","Enter");
        await p.waitForSelector(".research-dashboard");
      };
      await p.addInitScript(() => {
        const xhr = XMLHttpRequest.prototype;
        const open = xhr.open;
        const send = xhr.send;
        window.peerTrace = { active:0, aborted:0, overlap:false };
        xhr.open = function(method,url,...args) {
          this.endpoint = new URL(url,location.href).pathname;
          return open.call(this,method,url,...args);
        };
        xhr.send = function(...args) {
          const trace = window.peerTrace;
          if (this.endpoint === "/research" && trace.active) trace.overlap=true;
          if (this.endpoint === "/peer-comparison") {
            trace.active++;
            this.addEventListener("abort",()=>trace.aborted++);
            this.addEventListener("loadend",()=>trace.active--);
          }
          return send.apply(this,args);
        };
      });
      await p.goto(origin);
      assert.equal(research+comparisons,0);
      await analyze();
      for (const id of ["financial-overview","valuation","governance","evidence"]) {
        await go(id);
        if (id === "financial-overview") {
          await p.click(".explore-toggle");
          await p.waitForSelector(".explore-toggle[aria-expanded=true]");
          await p.waitForSelector(".explore-toggle + *:not(p)");
        }
      }
      await fit();
      assert.equal(comparisons,0);
      assert.equal(research,1);
      assert.equal(await p.locator("#peer-comparison").count(),Number(enabled));
      if (enabled) {
        const shot = async name => {
          await fit();
          await p.evaluate(()=>document.fonts.ready);
          await p.locator(width===1280 ? "#peer-comparison" : ".peer-results").evaluate((el,wide)=>{
            window.scrollBy(0,el.getBoundingClientRect().top-(wide?94:146));
          },width===1280);
          await p.screenshot({path:out+'/'+width+'-'+name+'.png'});
          if (width===320) {
            await p.locator("#peer-measure").evaluate(el=>window.scrollBy(0,el.getBoundingClientRect().top-145));
            await p.screenshot({path:out+'/320-values.png'});
          }
        };
        const run = async (mode,selector=".peer-results") => {
          scenario=mode;
          await p.locator(".peer-workspace .primary-button").press("Enter");
          submits++;
          await p.waitForSelector(selector);
          assert.equal(comparisons,submits);
          await fit();
        };
        await p.waitForSelector("#peer-0");
        await go("peer-comparison");
        await p.waitForFunction(()=>document.activeElement.id==="peer-comparison");
        await p.keyboard.press("Tab");
        assert.equal(await p.evaluate(()=>document.activeElement.id || document.activeElement.outerHTML.slice(0,100)),"peer-0");
        assert.ok((await p.locator("#peer-0").boundingBox()).y > (width===1280 ? 76 : 130));
        await p.fill("#peer-0","NORTH.NS");
        await p.locator(".peer-add").press("Enter");
        await p.fill("#peer-1","MERIDIAN.NS");
        assert.equal(comparisons,0);
        if (width!==1280) {
          await go("peer-comparison");
          await p.screenshot({path:out+'/'+width+'-selection.png'});
        }
        await run("ok");
        await p.selectOption("#peer-measure","Working capital");
        assert.deepEqual(await p.locator(".peer-results dd").allTextContents(),["10","0","-10","-5"]);
        await shot("corporate");
        await run("unknown");
        await p.getByText("No comparable measures available").waitFor();
        assert.equal(await p.locator(".peer-results dd:not(.peer-reason)").count(),0);
        if (width !== 320) await shot("unknown");
        await p.fill("#peer-1","Multiple");
        assert.equal(await p.locator(".peer-results").count(),0);
        await run("ok");
        await p.getByText("Use MERIDIAN.NS",{exact:false}).click();
        assert.equal(await p.inputValue("#peer-1"),"MERIDIAN.NS");
        assert.equal(comparisons,submits);
        await run("long");
        await p.fill("#peer-0","Missing");
        await p.getByRole("button",{name:"Remove peer 2"}).click();
        await run("ok");
        await p.getByText("No peers available").waitFor();
        await p.fill("#peer-0","NORTH.NS");
        await run("limit",".peer-workspace [role=alert]");
        assert.match(await p.locator(".peer-workspace [role=alert]").innerText(),/7 seconds/);
        await run("pending",".peer-workspace .secondary-button");
        await p.getByText("Cancel comparison").click();
        await p.getByText("Stopped waiting.",{exact:false}).waitFor();
        assert.equal(research,1);
        await run("pending",".peer-workspace .secondary-button");
        type="BANK";
        await analyze();
        await go("peer-comparison");
        assert.equal(await p.inputValue("#peer-0"),"");
        await p.fill("#peer-0","NORTH.NS");
        await p.locator(".peer-add")[width===1280?"click":"tap"]();
        await p.fill("#peer-1","MERIDIAN.NS");
        await run("ok");
        await p.locator(".peer-median").waitFor();
        if (width!==320) await shot("bank");
        await run("pending",".peer-workspace .secondary-button");
        await p.getByText("Analyze Another Company").click();
        await p.waitForSelector(".research-dashboard",{state:"detached"});
        assert.equal(research,2);
        assert.equal(comparisons,submits);
      }
      assert.deepEqual(await p.evaluate(()=>window.peerTrace),{active:0,aborted:enabled ? 3 : 0,overlap:false});
      assert.deepEqual(errors,[]);
      console.log({width,enabled,research,comparisons,submits});
      await p.close();
    }
  }
} finally { await browser.close(); }
