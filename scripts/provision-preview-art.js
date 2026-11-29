// Phase 2: provision registered public artwork for a disposable local release.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname,'..');
const origin = 'https://speed.marsl-game.com';
const expected = '960aaa6b973aaf3116b55b0b6c18d0a2cff9d407';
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
  assert.equal(c.version,'1.0.590');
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
  // Additional decorative game icons are intentionally not mirrored wholesale.
  const relevant=/^(?:unit|hero|map|ground|cy|backdrop|gear|mascot|commander|colony|beppo|ci|monster|human|chicken|alien|wood|stone|metal|food)-/;
  const keys=Object.keys(registry).filter(k=>relevant.test(k)||/^bg-(?:login|loading)(?:-m)?$/.test(k)).sort();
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
main().catch(e=>{console.error(e);process.exitCode=1;});
