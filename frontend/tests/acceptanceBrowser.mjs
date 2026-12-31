// Run with external Playwright after building the default frontend. No server or live traffic.
import assert from "node:assert/strict";
import process from "node:process";
import { mkdir } from "node:fs/promises";
import { printFixture } from "./printFixture.js";
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH,args:["--disable-background-networking"]});
const out="../artifacts/stage-8-9a";
await mkdir(out,{recursive:true});
const origin="http://127.0.0.1:49811";
const errors=[
  [422,"UNSUPPORTED_MARKET","Outside the supported market."],
  [409,"AMBIGUOUS_COMPANY","Multiple companies match."],
  [429,"API_RATE_LIMIT_EXCEEDED","Too many requests."],
  [502,"FINANCIAL_PROVIDER_UNAVAILABLE","Financial provider unavailable."],
  [200,"invalid","Report validation failed"],
  [0,"timeout","Research timed out"],
  [0,"network","Connection interrupted"]
];

async function verify(width,height) {
  const p=await browser.newPage({viewport:{width,height},hasTouch:width<800,serviceWorkers:"block",
    reducedMotion:width===320||width===768?"reduce":"no-preference"});
  p.setDefaultTimeout(4500);
  const cdp=await p.context().newCDPSession(p);
  const listeners=async()=> (await cdp.send("Runtime.evaluate",{includeCommandLineAPI:true,returnByValue:true,
    expression:'[window,document].map(t=>Object.fromEntries(Object.entries(getEventListeners(t)).map(([k,v])=>[k,v.length])))'})).result.value;
  let posts=0,submissions=0,chunks=0,report,mode;
  const unexpected=[];
  p.on("pageerror",e=>unexpected.push(e.message));
  await p.addInitScript(()=>{
    window.counts={active:0,aborts:0,prints:0};
    window.print=()=>window.counts.prints++;
    const send=XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send=function(...args){
      window.counts.active++;
      this.addEventListener("abort",()=>window.counts.aborts++);
      this.addEventListener("loadend",()=>window.counts.active--);
      if(window.simulateTimeout) this.timeout=100;
      return send.apply(this,args);
    };
  });
  await p.route("**/*",route=>{
    const req=route.request(), u=new URL(req.url());
    const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"content-type"};
    if(u.pathname==="/research"){
      if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
      posts++;
      assert.equal(req.method(),"POST");
      assert.deepEqual(req.postDataJSON(),{company:report.company});
      if(mode==="pending"||mode?.[1]==="timeout")return;
      if(mode?.[1]==="network")return route.abort();
      if(mode){
        const [status,code,message]=mode;
        return route.fulfill({status,headers,json:{code,message,retryAfterSeconds:9,candidates:[{canonicalName:"Candidate One",ticker:"ONE.NS"}]}});
      }
      return route.fulfill({headers,json:report});
    }
    if(req.method()==="GET" && u.origin===origin && /^\/(?:favicon.svg|(?:art|fonts|assets)\/[\w.-]+)?$/.test(u.pathname)){
      if(u.pathname.includes("FinancialCharts")&&u.pathname.endsWith(".js"))chunks++;
      return route.fulfill({path:"dist"+(u.pathname==="/" ? "/index.html" : u.pathname)});
    }
    unexpected.push(u.pathname);
    return route.abort();
  });
  const fit=async()=>assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
  const shot=async label=>{
    await fit();
    // Let navigation's 180 ms highlight transition settle before capturing the state.
    await p.waitForTimeout(250);
    if(label==="source" || label==="evidence")assert.equal(await p.inputValue("#report-jump"),"evidence");
    await p.screenshot({path:out+"/"+width+"-"+label+".png"});
  };
  const submit=async(kind,response=null)=>{
    mode=response;
    report=printFixture(kind);
    if(width===1024 && kind==="corporate"){
      report.company=report.financialData.company.name="Example Industrial Infrastructure and Manufacturing Services Limited";
      report.externalResearch.results[0].title+=" · "+ "Long source title with contextual qualifications. ".repeat(4);
    }
    await p.evaluate(timeout=>window.simulateTimeout=timeout,mode?.[1]==="timeout");
    const input=p.getByRole("textbox",{name:"Company name"});
    await input.fill(report.company);
    submissions++;
    if(mode==="pending") {
      await input.evaluate(el=>{const form=el.form;form.requestSubmit();form.requestSubmit()});
    } else await input.press("Enter");
    if(!mode)await p.locator(".issuer").waitFor();
    else if(mode==="pending")await p.getByRole("timer").waitFor();
    else {
      await p.getByRole("alert").waitFor();
      assert.ok((await p.getByRole("alert").innerText()).includes(mode[2]),mode[1]);
      if(mode[0]===409)await p.getByText(/Candidate One/).waitFor();
      if(mode[0]===429)await p.getByText(/9 seconds/).waitFor();
    }
    assert.equal(posts,submissions);
    await fit();
  };
  const go=async id=>{
    if(await p.locator("#report-jump").isVisible())await p.selectOption("#report-jump",id);
    else await p.locator(".report-nav button").filter({hasText:await p.locator("#"+id).textContent()}).press("Enter");
    await p.waitForFunction(id=>document.activeElement.id===id,id);
    assert.ok((await p.locator("#"+id).boundingBox()).y >= (width<=896?126:75),id);
  };
  await p.goto(origin);
  assert.equal(posts,0);
  await fit();
  if(width===1280)for(const error of errors)await submit("corporate",error);
  let previous;
  for(let cycle=0;cycle<2;cycle++){
    await submit("corporate","pending");
    await p.getByRole("button",{name:"Cancel research"}).click();
    await p.getByText("Research cancelled").waitFor();
    await submit("corporate");
    assert.equal(chunks,cycle);
    assert.equal(await p.locator("#peer-comparison").count(),0);
    assert.equal(await p.locator(".issuer h1").innerText(),report.company);
    assert.match(await p.locator(".report-rating").innerText(),/Unrated/);
    assert.deepEqual(await p.locator(".metric-grid dd").allTextContents(),["10.00%","6.25%","45.00%"]);
    await go("financial-overview");
    await p.locator(".explore-toggle").press("Enter");
    await p.locator("#figure-field").waitFor();
    assert.equal(chunks,1);
    await p.selectOption("#figure-field","netIncome");
    await p.getByRole("button",{name:"Previous fiscal period"}).press("Enter");
    assert.match(await p.locator(".figure-detail").innerText(),/INR 0 cr/);
    await p.selectOption("#figure-field","totalAssets");
    await p.getByRole("button",{name:"Next fiscal period"}).press("Enter");
    await p.getByRole("button",{name:"Next fiscal period"}).press("Enter");
    assert.match(await p.locator(".figure-detail").innerText(),/2026-06-30/);
    assert.equal(await p.locator(".figure-bars").count(),0);
    if(!cycle && width===320){
      await p.selectOption("#figure-field","totalShareholderEquity");
      await p.locator("#figure-field").evaluate(el=>el.scrollIntoView({block:"center"}));
      await shot("explorer");
    }
    await p.locator(".explore-toggle").click();
    await go("statements");
    for(const name of ["Balance sheet","Cash flow statement","Income statement"]){
      await p.getByRole("button",{name,exact:true}).click();
      const table=p.locator(".statement-scroll");
      assert.match(await table.innerText(), name==="Balance sheet"?/2026-06-30/:/2026-03-31/);
      await table.evaluate(el=>el.scrollLeft=el.scrollWidth);
      await fit();
    }
    await go("valuation");
    await p.keyboard.press("Tab");
    assert.ok(await p.locator(".valuation summary:focus-visible").count());
    await p.keyboard.press("Enter");
    assert.match(await p.locator(".valuation").innerText(),/Observed P\/E/i);
    await p.locator(".valuation details[open]").waitFor();
    if(!cycle && width===768)await shot("valuation");
    await go("governance");
    assert.match(await p.locator(".evidence-panel").first().innerText(),/Unconfirmed claim/);
    await p.locator(".governance-lead a").first().press("Enter");
    await p.waitForFunction(()=>location.hash==="#research-source-0");
    const links=p.locator(".research-sources a");
    assert.equal(await links.count(),3);
    for (let i=1;i<=3;i++) assert.equal(await p.getByRole("link",{name:new RegExp("Open source "+i+" in a new tab")}).count(),1);
    assert.match(await links.first().ariaSnapshot(),/new tab/);
    if(!cycle && width===1024)await shot("source");
    await go("evidence");
    for(const summary of await p.locator(".evidence-notes summary").all())await summary.press("Enter");
    assert.equal(await p.locator(".evidence-notes details[open]").count(),3);
    assert.match(await p.locator(".research-evidence").innerText(),/at retrieval/);
    if(!cycle && width===1440)await shot("evidence");
    await p.locator(".export-action").click();
    const paper=p.locator(".research-paper");
    const printed=await paper.textContent();
    for(const field of [report.reasoning,report.overview,report.fundamentalAssessment.financialHealth,report.ticker,
      "10.00%","6.25%","45.00%","Unclassified","Observed P/E","Unconfirmed claim","Pending approval","2026-06-30",
      "2026-07-17 09:35:00 UTC","2026-07-17 09:30:00 UTC","2026-07-10 UTC","Offline fixture"])assert.ok(printed.includes(field),field);
    assert.ok((await paper.locator("style").textContent()).includes("INSIGHT INVESTOR · "+report.ticker));
    await p.evaluate(()=>window.dispatchEvent(new Event("afterprint")));
    await paper.waitFor({state:"detached"});
    assert.equal(posts,submissions);
    await p.getByText("Analyze Another Company").click();
    await submit(cycle?"missing":"bank");
    if(cycle)assert.equal(await p.locator(".metric-grid").count(),0);
    else assert.match(await p.locator(".statement-scroll").innerText(),/Interest income/);
    await p.locator(".masthead button").click();
    await p.locator(".research-dashboard").waitFor({state:"detached"});
    assert.equal(await p.locator(".research-paper,.figure-explorer,.research-dashboard,[role=timer]").count(),0);
    assert.equal(posts,submissions);
    const counts=await listeners();
    if(previous)assert.deepEqual(counts,previous);
    previous=counts;
  }
  assert.deepEqual(unexpected,[]);
  const trace=await p.evaluate(()=>window.counts);
  assert.deepEqual(trace,{active:0,aborts:2,prints:2});
  console.log({width,posts,submissions,chunks,trace,afterprint:previous[0].afterprint??0});
  await p.close();
}
try {
  for (const [w,h] of [[1280,800],[320,568],[1440,900],[1024,768],[768,1024],[390,844]]) await verify(w,h);
} finally {await browser.close()}
