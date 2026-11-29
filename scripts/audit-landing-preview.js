// Read-only baseline capture. Run against an isolated release, never production.
const { chromium, webkit, devices } = require('playwright');
const { spawn } = require('node:child_process');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const output = path.resolve(process.argv[2] || 'landing-baseline');
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'marsl-landing-'));
  const sock = net.createServer();
  await new Promise((resolve,reject) => sock.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port = sock.address().port;
  await new Promise(resolve => sock.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath,[path.resolve(__dirname,'../dist/server.js')],{
    env:{PATH:process.env.PATH,HOST:'127.0.0.1',PORT:String(port),SERVER_ID:'open-test',DATA_DIR:dir,INVITE_CODE:'off'},
    stdio:['ignore','ignore','ignore']
  });
  const closed = once(child,'close');
  const report = { screenshots:[], layouts:[] };
  try {
    let ready;
    for(let i=0;i<150;i++){
      ready=await fetch(base+'/api/config').catch(()=>null);
      if(ready?.ok)break;
      await delay(100);
    }
    assert.ok(ready?.ok,'Local release did not start');
    report.version=(await ready.json()).version;
    for(const name of ['fields','colony','army','map','board','commander','chicken','alien','human']){
      const response=await fetch(base+'/shots/'+name+'.webp');
      assert.ok(response.ok,name);
      const bytes=Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString('ascii',8,12),'WEBP');
      await writeFile(path.join(output,name+'.webp'),bytes);
      report.screenshots.push({name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    }
    for(const [name,engine,options] of [
      ['desktop',chromium,{viewport:{width:1440,height:1000},deviceScaleFactor:1}],
      ['android',chromium,devices['Pixel 7']],
      ['ios',webkit,devices['iPhone 13']]
    ]){
      const browser=await engine.launch();
      try{
        const context=await browser.newContext({...options,locale:'en-US',reducedMotion:'reduce',serviceWorkers:'block'});
        const page=await context.newPage();
        const errors=[];
        page.on('pageerror',e=>errors.push(String(e)));
        await page.route('**/*',route=>{
          const u=new URL(route.request().url());
          return u.origin===base||u.protocol==='data:'||u.protocol==='blob:'?route.continue():route.abort();
        });
        await page.goto(base+'/',{waitUntil:'domcontentloaded'});
        await page.locator('#app .lp').waitFor({timeout:45000});
        await page.evaluate(async()=>{
          await document.fonts.ready;
          for(const image of document.querySelectorAll('.lp img'))image.loading='eager';
          await Promise.all([...document.querySelectorAll('.lp img')].map(im=>im.decode().catch(()=>{})));
        });
        const layout=await page.evaluate(()=>({
          viewport:{width:innerWidth,height:innerHeight},
          scrollWidth:document.documentElement.scrollWidth,
          images:[...document.querySelectorAll('.lp img')].map(im=>{
            const r=im.getBoundingClientRect();
            return {src:im.getAttribute('src'),alt:im.alt,natural:[im.naturalWidth,im.naturalHeight],display:[Math.round(r.width),Math.round(r.height)],loaded:im.complete&&im.naturalWidth>0};
          }),
          sections:[...document.querySelectorAll('.lp section')].map(el=>({heading:el.querySelector('h2,h3')?.textContent||'',width:Math.round(el.getBoundingClientRect().width)}))
        }));
        const previews = layout.images.filter(image => image.src.startsWith('/shots/'));
        assert.equal(new Set(previews.map(image => image.src.split('?')[0])).size, 8, name+' preview set');
        assert.ok(previews.every(image => image.loaded && image.display.every(size => size > 0)), name+' preview rendering');
        assert.deepEqual(errors, [], name+' runtime errors');
        await page.screenshot({path:path.join(output,name+'-hero.png'),animations:'disabled'});
        await page.screenshot({path:path.join(output,name+'-full.png'),fullPage:true,animations:'disabled'});
        report.layouts.push({name,...layout,errors});
        console.log(name,JSON.stringify({viewport:layout.viewport,scrollWidth:layout.scrollWidth,images:layout.images,errors}));
        await context.close();
      }finally{await browser.close();}
    }
  }finally{
    await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
    child.kill();
    await closed;
    await rm(dir,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
