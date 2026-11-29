// Phase 2: provision registered public artwork for a disposable local release.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname,'..');
const origin = 'https://speed.marsl-game.com';
const expected = process.env.GITHUB_SHA || process.env.PREVIEW_COMMIT;
assert.match(expected || '', /^[a-f0-9]{40}$/, 'Set PREVIEW_COMMIT to the deployed commit for local captures');
const hash = data => createHash('sha256').update(data).digest('hex');
async function get(url) {
  return fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000),headers:{'User-Agent':'MarsL-preview-art-audit/1.0'}});
}
async function config() {
  const r=await get(origin+'/api/config');
  assert.ok(r.ok,'Public Speed configuration unavailable: '+r.status);
  const c=await r.json();
  assert.equal(c.server,'speed-test');
  assert.equal(c.commit,expected,'Live release changed; rebase and review before fetching art');

  return {version:c.version,commit:c.commit,server:c.server};
}
async function main(){
  const output=path.resolve(process.argv[2]||'landing-demo');
  await fs.mkdir(output,{recursive:true});
  const art=path.join(root,'dist','art');
  await fs.mkdir(art,{recursive:true});
  const managed=JSON.parse(await fs.readFile(path.join(root,'dist','building-art-sha256.json'),'utf8'));
  const source=await fs.readFile(path.join(root,'server.js'),'utf8');
  const match=source.match(/const FIELD_ART_META = (\{[^\n]+\});/);
  assert.ok(match,'Sprite registry not found');
  const registry=JSON.parse(match[1]);
  // Include all scenery, tribe/unit/commander, gear and core UI artwork used by preview scenes.
  // Observed in the first authenticated browser run, not the entire icon catalogue.
  const observed = new Set(["crate-bronze","crate-bronze-open","crate-gold","crate-silver","gi-abacus","gi-alien","gi-arena","gi-astro","gi-attack","gi-axe","gi-backpack","gi-barrier","gi-book","gi-box","gi-brain","gi-bricks","gi-cashBundle","gi-charge","gi-chart","gi-check","gi-chick","gi-clipboard","gi-compass","gi-coral","gi-crane","gi-crown","gi-dash","gi-dish","gi-dna","gi-door","gi-dropper","gi-exchange","gi-expand","gi-factory","gi-feather","gi-galaxy","gi-gear","gi-glove","gi-hammers","gi-handshake","gi-hardhat","gi-helmet","gi-hen","gi-house","gi-jet","gi-landing","gi-lifebuoy","gi-lock","gi-locpin","gi-medal","gi-megaphone","gi-minus","gi-moai","gi-news","gi-office","gi-orb","gi-pan","gi-party","gi-paws","gi-pencil","gi-petri","gi-pin","gi-pine","gi-planet","gi-plate","gi-plus","gi-question","gi-raygun","gi-rover","gi-saucer","gi-scales","gi-scope","gi-scorpion","gi-shieldG","gi-shieldO","gi-shieldS","gi-shrink","gi-shush","gi-siren","gi-snow","gi-spaceCash","gi-sparkles","gi-speaker","gi-sprout","gi-suncloud","gi-swordG","gi-swordR","gi-takeoff","gi-target","gi-telescope","gi-temple","gi-templeA","gi-time","gi-tophat","gi-tunnelworm","gi-user","gi-volcano","gi-wheat","gi-whiteflag","gi-wrench","gi-zzz"]);
  for(const key of observed)assert.ok(registry[key],'Unregistered observed sprite: '+key);
  const relevant=/^(?:unit|hero|map|ground|cy|backdrop|gear|mascot|commander|colony|beppo|ci|monster|human|chicken|alien|wood|stone|metal|food)-/;
  const keys=Object.keys(registry).filter(k=>relevant.test(k)||observed.has(k)||/^bg-(?:login|loading)(?:-m)?$/.test(k)).sort();
  const report={origin,expected,managed:[],public:[],missing:[],requested:keys.length};
  try{
    report.before=await config();
    for(const key of keys){
      assert.match(key,/^[a-zA-Z0-9_-]+$/);
      const filename=key+'.webp',target=path.join(art,filename);
      if(managed[filename]){
        const bytes=await fs.readFile(target);
        assert.equal(hash(bytes),managed[filename],filename+' managed hash mismatch');
        report.managed.push({filename,sha256:hash(bytes),bytes:bytes.length});
        continue;
      }
      // Sequential and deliberately rate-limited; never use the OpenTest pilot.
      await delay(450);
      let response;
      try{response=await get(origin+'/art/'+filename);}
      catch(error){report.missing.push({filename,error:String(error)});continue;}
      if(response.status===429||response.status===403)throw Error('Asset source throttled or blocked: '+response.status+'; aborting without retries');
      if(!response.ok){report.missing.push({filename,status:response.status});continue;}
      const declared=Number(response.headers.get('content-length')||0);
      assert.ok(declared<=5*1024*1024,filename+' too large');
      const data=Buffer.from(await response.arrayBuffer());
      assert.ok(data.length<=5*1024*1024&&data.length>=16,filename+' invalid size');
      assert.equal(data.toString('ascii',0,4),'RIFF',filename);
      assert.equal(data.toString('ascii',8,12),'WEBP',filename);
      await fs.writeFile(target,data);
      report.public.push({filename,sha256:hash(data),bytes:data.length,expectedSize:[registry[key].w,registry[key].h]});
    }
    report.after=await config();
    assert.deepEqual(report.before,report.after);
    console.log('Preview art: '+report.managed.length+' managed, '+report.public.length+' public, '+report.missing.length+' unavailable');
    if(report.missing.length)console.log('Unavailable: '+JSON.stringify(report.missing));
  }finally{await fs.writeFile(path.join(output,'art-report.json'),JSON.stringify(report,null,2));}
}
// Fetch additional registered artwork only when a local preview actually references it.
// All browser traffic stays on loopback; the explicit public read happens here.
async function createMissingArtLoader() {
  const before=await config();
  const source=await fs.readFile(path.join(root,'server.js'),'utf8');
  const registry=JSON.parse(source.match(/const FIELD_ART_META = (\{[^\n]+\});/)[1]);
  const art=path.join(root,'dist','art');
  const pending=new Map(), fetched=[], errors=[];
  let queue=Promise.resolve(), stopped=false;
  async function ensure(filename){
    if(!/^[a-zA-Z0-9_-]+\.webp$/.test(filename)||!Object.hasOwn(registry,filename.slice(0,-5)))return false;
    try{await fs.access(path.join(art,filename));return true;}catch{}
    if(pending.has(filename))return pending.get(filename);
    if(pending.size>=100){stopped=true;errors.push({filename,error:'Additional asset limit reached'});return false;}
    const task=queue.then(async()=>{
      if(stopped)return false;
      await delay(450);
      try{
        const r=await get(origin+'/art/'+filename);
        if(r.status===429||r.status===403){stopped=true;throw Error('Asset source throttled or blocked: '+r.status);}
        if(!r.ok)throw Error('HTTP '+r.status);
        assert.ok(Number(r.headers.get('content-length')||0)<=5*1024*1024);
        const data=Buffer.from(await r.arrayBuffer());
        assert.ok(data.length>=16&&data.length<=5*1024*1024);
        assert.equal(data.toString('ascii',0,4),'RIFF');
        assert.equal(data.toString('ascii',8,12),'WEBP');
        await fs.writeFile(path.join(art,filename),data);
        fetched.push({filename,sha256:hash(data),bytes:data.length});
        return true;
      }catch(error){errors.push({filename,error:String(error)});return false;}
    });
    pending.set(filename,task);
    queue=task.then(()=>{},()=>{});
    return task;
  }
  async function finish(){await queue;const after=await config();assert.deepEqual(before,after);return {before,after,fetched,errors};}
  return {ensure,finish};
}
module.exports={createMissingArtLoader};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
