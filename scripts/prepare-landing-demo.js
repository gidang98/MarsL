// Phase 2: authenticated, disposable demonstration worlds using the real game API.
const { chromium, webkit, devices } = require('playwright');
const { spawn } = require('node:child_process');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createMissingArtLoader}=require('./provision-preview-art');

const specs=[
  {tribe:'human',username:'DemoHuman',name:'Olympus Station',hero:'Nova',level:18},
  {tribe:'chicken',username:'DemoChicken',name:'Golden Nest',hero:'Captain Cluck',level:20},
  {tribe:'alien',username:'DemoAlien',name:'Emerald Crater',hero:'Orbit',level:16},
];
const buildings=['hq','warehouse','granary','barracks','wall','lab','weaponry','market','hangar','hospital','greenhouse','workshop','hub','sawmill','kiln','foundry','bakery'];
const levels=[14,12,12,12,8,10,8,9,10,7,8,8,8,5,5,5,5];
async function freePort(){
  const s=net.createServer();
  await new Promise((resolve,reject)=>s.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=s.address().port;
  await new Promise(resolve=>s.close(resolve));
  return port;
}
async function request(context,base,route,body){
  const r=body===undefined?await context.request.get(base+route):await context.request.post(base+route,{headers:{Origin:base},data:body});
  const data=await r.json();
  assert.ok(r.ok(),route+' HTTP '+r.status()+': '+JSON.stringify(data).slice(0,200));
  return data;
}
function seed(db,spec,snapshot){
  const row=db.prepare('SELECT * FROM colonies WHERE id=?').get(snapshot.colonyId);
  assert.ok(row&&row.tribe===spec.tribe);
  const state=JSON.parse(row.state), now=Date.now();
  state.buildings=state.buildings.map((b,i)=>i<buildings.length?{type:buildings[i],level:levels[i]}:{type:null,level:0});
  state.fields=state.fields.map((f,i)=>({...f,level:[5,9,12,16,8,11,14,7,10,16,13,9][i]}));
  state.res={wood:3800,stone:3200,metal:2900,food:4200};
  state.troops={};state.research={};state.upgrades={};state.away={};
  snapshot.units.forEach((unit,i)=>{
    state.troops[unit.key]=[120,80,40,12,65,20,16,9,6,5,1,2][i]||2;
    state.research[unit.key]=true;
    state.upgrades[unit.key]=i<8?3:1;
  });
  state.lastUpdate=now;
  db.prepare('UPDATE colonies SET name=?,state=? WHERE id=?').run(spec.name,JSON.stringify(state),row.id);
  const item=(slot,tier)=>({id:spec.tribe+'-'+slot,kind:'gear',slot,tier,rank:1,aff:[]});
  const hero={name:spec.hero,arch:'warlord',home:row.id,level:spec.level,xp:900,pts:{str:20,orders:12},away:0,hurtUntil:0,lockUntil:0,move:null,quirk:'stubborn',gear:{weapon:item('weapon',3),armor:item('armor',2),helmet:item('helmet',3),boots:item('boots',2),trinket:item('trinket',2)},bag:[{...item('weapon',2),id:spec.tribe+'-reserve'}],stats:{fights:32,wins:24,xp:10000,adv:8}};
  db.prepare('UPDATE users SET hero=?,protected_until=0 WHERE id=?').run(JSON.stringify(hero),row.user_id);
}
function placeTogether(db,chunk,ids){
  // Select legal free tiles in a compact area around an existing camp.
  const occupied=new Set(db.prepare('SELECT x,y FROM colonies').all().map(r=>r.x+'|'+r.y));
  const options=[];
  for(let y=0;y<chunk.size;y++)for(let x=0;x<chunk.size;x++){
    if(chunk.mixes[y][x]==='.')continue;
    const px=chunk.origin.x+x,py=chunk.origin.y-y;
    if(!occupied.has(px+'|'+py))options.push({x:px,y:py});
  }
  for(const camp of chunk.camps){
    const choices=options.filter(p=>Math.max(Math.abs(p.x-camp.x),Math.abs(p.y-camp.y))<=3).sort((a,b)=>Math.hypot(a.x-camp.x,a.y-camp.y)-Math.hypot(b.x-camp.x,b.y-camp.y)||a.x-b.x||a.y-b.y);
    if(choices.length<ids.length)continue;
    ids.forEach((id,i)=>db.prepare('UPDATE colonies SET x=?,y=? WHERE id=?').run(choices[i].x,choices[i].y,id));
    return {x:camp.x,y:camp.y};
  }
  throw Error('Could not find legal clustered demo colony positions');
}
// Wait for the CURRENT visible image set, not a stale snapshot of map tiles.
// Map updates can replace nodes while their prior decode promises are pending.
async function imageReadiness(page){
  await page.evaluate(()=>document.fonts.ready);
  let stable=0,last='',bad=[];
  for(let attempt=0;attempt<40;attempt++){
    const result=await page.evaluate(async()=>{
      const visible=()=>[...document.querySelectorAll('#app img, #sheet img')].filter(im=>im.getBoundingClientRect().width>0&&im.getBoundingClientRect().height>0);
      const images=visible();
      for(const im of images)im.loading='eager';
      await Promise.race([Promise.allSettled(images.map(im=>im.decode())),new Promise(r=>setTimeout(r,500))]);
      const current=visible();
      return {signature:current.map(im=>im.currentSrc||im.src).sort().join('|'),count:current.length,bad:current.filter(im=>!im.complete||!im.naturalWidth).map(im=>im.getAttribute('src'))};
    });
    bad=result.bad;
    if(result.count>0&&!bad.length&&result.signature===last){if(++stable>=2)return [];}else stable=0;
    last=result.signature;
    await delay(250);
  }
  return bad.length?bad:['image-set-did-not-stabilize'];
}
async function main(){
  const output=path.resolve(process.argv[2]||'landing-demo');
  await mkdir(output,{recursive:true});
  const dir=await mkdtemp(path.join(os.tmpdir(),'marsl-preview-'));
  const port=await freePort(),base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[path.resolve(__dirname,'../dist/server.js')],{
    env:{PATH:process.env.PATH,HOST:'127.0.0.1',PORT:String(port),SERVER_ID:'open-test',DATA_DIR:dir,INVITE_CODE:'off'},stdio:['ignore','ignore','ignore']
  });
  const closed=once(child,'close');
  const report={fixtures:[],browsers:[],errors:[],captures:[]};
  const staging=path.join(dir,'captures');
  await mkdir(staging);
  let browser,db;
  try{
    let ready;
    for(let i=0;i<150;i++){ready=await fetch(base+'/api/config').catch(()=>null);if(ready?.ok)break;await delay(100);}
    assert.ok(ready?.ok,'Local release unavailable');
    report.version=(await ready.json()).version;
    const artLoader=await createMissingArtLoader();
    browser=await chromium.launch();
    db=new DatabaseSync(path.join(dir,'marsl.db'));db.exec('PRAGMA busy_timeout=4000');
    const sessions=[];
    for(const spec of specs){
      const ctx=await browser.newContext({locale:'en-US',serviceWorkers:'block'});
      await request(ctx,base,'/api/register',{username:spec.username,password:'Demo-only-3941!xyz',dob:'1990-01-01'});
      const hop=await request(ctx,base,'/api/hop',{server:'open-test'});
      const t=new URL(hop.url,base).searchParams.get('hop');assert.ok(t);
      await request(ctx,base,'/api/hop/enter',{t,tribe:spec.tribe});
      const initial=await request(ctx,base,'/api/colony');
      seed(db,spec,initial);
      sessions.push({ctx,spec,id:initial.colonyId});
    }
    const chunk=await request(sessions[0].ctx,base,'/api/map?r=24');
    report.center=placeTogether(db,chunk,sessions.map(s=>s.id));
    db.prepare("INSERT INTO settings(key,value) VALUES('landmarks_open','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    const cx=report.center.x,cy=report.center.y;
    for(const s of sessions){
      const snap=await request(s.ctx,base,'/api/colony');
      assert.equal(snap.tribe.key,s.spec.tribe);
      assert.equal(snap.colony,s.spec.name);
      assert.ok(snap.buildings.length>=17);
      assert.ok(snap.fields.some(f=>f.level>=16));
      assert.ok(snap.units.filter(u=>u.home>0).length>=8);
      assert.equal(snap.hero.level,s.spec.level);
      const map=await request(s.ctx,base,'/api/map?x='+cx+'&y='+cy+'&r=12');
      assert.ok(sessions.every(v=>map.colonies.some(c=>c.id===v.id)));
      assert.ok(map.camps.length>0);
      report.fixtures.push({tribe:s.spec.tribe,colony:snap.colony,buildings:snap.buildings.length,fields:snap.fields.map(f=>f.level),units:snap.units.filter(u=>u.home>0).length,hero:snap.hero.level,mapColonies:map.colonies.length,mapCamps:map.camps.length,mapLandmarks:map.landmarks.length});
      const state=await s.ctx.storageState();
      // Verify authenticated UI in a fresh browser context with local cookies only.
      for(const [device,engine,options] of [
        ['desktop',chromium,{viewport:{width:1440,height:1000},deviceScaleFactor:1}],
        ['android',chromium,devices['Pixel 7']],
        ['ios',webkit,devices['iPhone 13']]
      ]){
        const b=await engine.launch();
        try{
          const ctx=await b.newContext({...options,storageState:state,locale:'en-US',reducedMotion:'reduce',serviceWorkers:'block'});
          await ctx.addInitScript(()=>sessionStorage.setItem('marsl_play','1'));
          const page=await ctx.newPage(),errors=[],failed=new Set();
          page.on('pageerror',e=>errors.push(String(e)));
          page.on('response',r=>{if(r.status()>=400&&new URL(r.url()).pathname.startsWith('/art/'))failed.add(new URL(r.url()).pathname);});
          await page.route('**/*',async route=>{
            const u=new URL(route.request().url());
            if(u.origin===base){
              if(u.pathname.startsWith('/art/'))await artLoader.ensure(u.pathname.slice(5));
              return route.continue();
            }
            return u.protocol==='data:'||u.protocol==='blob:'?route.continue():route.abort();
          });
          const skipTour = await ctx.request.post(base+'/api/onboard', {data:{do:'off'}});
          assert.ok(skipTour.ok(), 'Demo onboarding could not be dismissed');
          await page.goto(base+'/',{waitUntil:'domcontentloaded'});
          await page.waitForFunction(()=>window.__marslUp===1&&window.data&&document.body.classList.contains('in'),{},{timeout:45000});
          for(const view of ['resources','buildings','troops','map','commander']){
            if(view==='commander'){
              await page.evaluate(()=>{window.heroTab='bag';window.openSheet('hero',null);});
              await page.waitForFunction(()=>document.querySelectorAll('#sheet [data-hero-off]').length===5,{},{timeout:20000});
            }else await page.evaluate(v=>{window.view=v;if(v==='map')window.openMap();else window.renderColony(window.data);},view);
            if(view==='map')await page.waitForFunction(()=>window.map&&window.map.chunk&&window.map.chunk.rows,{},{timeout:20000});
            const bad=await imageReadiness(page);
            report.browsers.push({tribe:s.spec.tribe,device,view,failedImages:bad});
            if(!bad.length){
              // Raw candidate compositions, never published automatically.
              const name=s.spec.tribe+'-'+device+'-'+view+'.png';
              assert.equal(await page.locator('.onb.on:visible').count(),0,'Tour covers preview');
              await page.screenshot({path:path.join(staging,name),animations:'disabled',scale:'css'});
              const after=await imageReadiness(page);
              report.browsers.push({tribe:s.spec.tribe,device,view,failedImages:after});
              if(!after.length)report.captures.push(name);
            }
          }
          report.errors.push(...errors.map(e=>({tribe:s.spec.tribe,device,error:e})));
          report.browsers.push({tribe:s.spec.tribe,device,failedArt:[...failed]});
          await ctx.close();
        }finally{await b.close();}
      }
      await s.ctx.close();
    }
    report.additionalArt=await artLoader.finish();
    console.log('Additional preview artwork: '+JSON.stringify(report.additionalArt));
    assert.deepEqual(report.additionalArt.errors,[],'Additional artwork retrieval failed');
    console.log('Demo fixtures: '+JSON.stringify(report.fixtures));
    console.log('Demo UI errors: '+JSON.stringify(report.errors));
    assert.deepEqual(report.errors,[],'Browser runtime errors');
    const missing=report.browsers.flatMap(r=>[...(r.failedImages||[]),...(r.failedArt||[])]);
    assert.deepEqual([...new Set(missing)],[],'Missing visible/loaded preview artwork');
    assert.equal(report.captures.length,45,'Expected 3 tribes x 3 devices x 5 views');
    // Promote candidates only after every fixture and image gate passes.
    const {cp}=require('node:fs/promises');
    await cp(staging,path.join(output,'candidates'),{recursive:true});
    report.ready=true;
    console.log('Verified candidate captures: '+report.captures.length);
  }finally{
    await writeFile(path.join(output,'demo-report.json'),JSON.stringify(report,null,2));
    if(db)db.close();
    if(browser)await browser.close();
    child.kill();await closed;
    await rm(dir,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
