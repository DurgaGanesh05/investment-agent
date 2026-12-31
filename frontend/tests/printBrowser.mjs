// External Playwright runner, serving only the local production build and synthetic reports.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import process from "node:process";
import { printFixture } from "./printFixture.js";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args:["--disable-background-networking"] });
const out = "../artifacts/stage-8-9a";
await mkdir(out,{recursive:true});
try {
  for (const [width,height,kind] of [[1280,800,"corporate"],[390,844,"bank"],[320,568,"missing"]]) {
    const page = await browser.newPage({viewport:{width,height},serviceWorkers:"block",hasTouch:width<500});
    page.setDefaultTimeout(4000);
    let report = printFixture(kind);
    const unexpected = [], requests = [];
    let posts = 0;
    page.on("pageerror",e=>unexpected.push(e.message));
    await page.route("**/*",route=>{
      const req=route.request(), url=new URL(req.url());
      requests.push(url.pathname);
      const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"content-type"};
      if (url.pathname==="/research" && req.method()==="OPTIONS") return route.fulfill({status:204,headers});
      if (url.pathname==="/research" && req.method()==="POST") {
        posts++;
        assert.deepEqual(req.postDataJSON(),{company:report.company});
        return route.fulfill({headers,json:report});
      }
      if (req.method()==="GET" && url.origin==="http://127.0.0.1:49811" &&
        /^\/(?:favicon.svg|(?:art|fonts|assets)\/[\w.-]+)?$/.test(url.pathname)) {
        return route.fulfill({path:"dist"+(url.pathname==="/" ? "/index.html" : url.pathname)});
      }
      unexpected.push(url.pathname);
      return route.abort();
    });
    await page.addInitScript(()=>{
      window.printCalls=0;
      window.print=()=>{
        if (!document.querySelector(".research-paper")) throw new Error("Missing print document");
        window.printCalls++;
      };
    });
    await page.goto("http://127.0.0.1:49811/");
    const action=page.locator(".export-action"), paper=page.locator(".research-paper");
    const analyze=async()=>{
      await page.fill("#research-company",report.company);
      await page.press("#research-company","Enter");
      await action.waitFor();
      await page.evaluate(()=>document.fonts.ready);
    };
    assert.equal(await action.count(),0);
    await analyze();
    assert.equal(await page.evaluate(()=>window.printCalls),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.screenshot({path:out+"/"+width+"-export.png"});
    await page.getByRole("button",{name:"Balance sheet",exact:true}).click();
    const initial=requests.length;
    await action.press("Enter");
    assert.equal(await paper.count(),1);
    await page.evaluate(()=>window.dispatchEvent(new Event("afterprint")));
    await paper.waitFor({state:"detached"});
    await action.click();
    const content=await paper.evaluate(el=>el.textContent);
    for (const field of [report.company,report.reasoning,report.overview,report.investmentThesis,
      ...report.strengths,...report.risks,report.bullCase,report.bearCase,"Income statement","Balance sheet",
      "Cash flow statement","Sources consulted","Unrated","Unknown reporting basis"]) assert.ok(content.includes(field),field);
    assert.doesNotMatch(content,/Peer comparison|Analyze New|Print \/ Save|javascript:/i);
    assert.equal(await paper.locator("button,input,select,details,img").count(),0);
    assert.equal(await paper.locator("a").count(),kind==="missing"?0:3);
    assert.equal(await page.evaluate(()=>window.printCalls),2);
    await page.emulateMedia({media:"print"});
    await page.evaluate(()=>document.fonts.ready);
    await writeFile("/tmp/stage89a-"+kind+".txt",await paper.innerText());
    await page.pdf({path:out+"/"+kind+".pdf",preferCSSPageSize:true,printBackground:false,displayHeaderFooter:false});
    await page.emulateMedia({media:"screen"});
    await page.evaluate(()=>window.dispatchEvent(new Event("afterprint")));
    await paper.waitFor({state:"detached"});
    assert.equal(requests.length,initial);
    assert.equal(posts,1);
    assert.ok(await action.isVisible());
    assert.equal(await page.locator(".statement-options [aria-pressed=true]").innerText(),"Balance sheet");
    await action.click();
    const prior=report.company;
    report=printFixture(kind==="bank"?"corporate":"bank");
    await analyze();
    assert.equal(await paper.count(),0);
    await action.click();
    assert.ok(!(await paper.textContent()).includes(prior));
    await page.locator(".masthead button").click();
    await action.waitFor({state:"detached"});
    assert.equal(await paper.count(),0);
    assert.equal(posts,2);
    assert.deepEqual(unexpected,[]);
    assert.ok(!requests.some(path=>/FinancialCharts|peer-comparison|PeerWorkspace/.test(path)));
    console.log({width,posts,prints:await page.evaluate(()=>window.printCalls),unexpected});
    await page.close();
  }
} finally { await browser.close(); }
