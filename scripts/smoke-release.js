const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Script } = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

let translationAuditDone = false;
async function browserSmoke(base, playerCookies) {
  const { chromium, webkit, devices } = require('playwright');
  for (const [engine, device] of [[chromium,'Pixel 7'],[webkit,'iPhone 13']]) {
    const browser=await engine.launch({headless:true});
    try {
      // Keep the failure active across the automatic refresh so the recovery button is exercised.
      const recovery = await browser.newContext({ ...devices[device] });
      try {
        const broken = await recovery.newPage();
        const script = /\/game-assets\/[a-f0-9]{64}\.js(?:\?|$)/;
        await broken.route(script, route => device === 'Pixel 7' ? route.abort() :
          route.fulfill({ contentType: 'application/javascript', body: 'function incomplete(' }));
        await broken.goto(base + '/', { waitUntil: 'commit' });
        const retry = broken.getByRole('button', { name: 'Try again', exact: true });
        await retry.waitFor({ timeout: 50000 });
        await broken.unroute(script);
        await retry.click();
        await broken.locator('[data-landing="register"]').first().waitFor({ timeout: 45000 });
      } finally { await recovery.close(); }
      const context=await browser.newContext({...devices[device]});
      const page=await context.newPage();
      const errors=[];page.on('pageerror',e=>errors.push(String(e)));
      // Simulate an old cached shell referencing a retired main-script hash.
      let first=true;
      await page.route(base+'/**',async route=>{
        if(first && route.request().isNavigationRequest() && new URL(route.request().url()).pathname==='/'){
          first=false;
          const response=await route.fetch();
          const html=(await response.text()).replace(/\/game-assets\/[a-f0-9]{64}\.js/, '/game-assets/'+'0'.repeat(64)+'.js');
          return route.fulfill({response,body:html});
        }
        return route.continue();
      });
      await page.goto(base+'/',{waitUntil:'domcontentloaded'});
      try {
        await page.waitForFunction(()=>window.__marslUp===1 && !!document.querySelector('#app .lp, #app .panel.auth:not(.boot .auth)'),{},{timeout:45000});
      } catch (error) {
        // say what the page was doing, so a slow or stuck start can be told apart from a broken one
        const state = await page.evaluate(() => ({
          url: location.href, up: window.__marslUp || 0, ready: document.readyState,
          app: (document.getElementById('app') || {}).innerText?.slice(0, 160),
          assets: performance.getEntriesByType('resource').filter(r => r.name.includes('/game-assets/') || r.name.includes('/api/')).map(r => new URL(r.name).pathname.slice(0, 40) + ' ' + Math.round(r.startTime) + '+' + Math.round(r.duration) + 'ms ' + (r.responseStatus || '')),
        })).catch(e => ({ evaluate: String(e) }));
        throw new Error(device + ' start page did not come up: ' + JSON.stringify(state) + ' errors: ' + errors.join('; '), { cause: error });
      }
      assert.equal(errors.length,0,device+': '+errors.join('; '));
      assert.ok(!new URL(page.url()).searchParams.has('_marsl_reload'));
      // the start page ships without the game code (lib/lazy-chunks.js): nothing behind the login is fetched before the browser is idle
      const lazy = await page.evaluate(() => ({ split: !!(window.LZ_FILES && LZ_FILES.game && window.LZ_CSS), early: performance.getEntriesByType('resource').some(r => /\/lz-(game|css)-/.test(r.name) && r.startTime < 300) }));
      assert.ok(lazy.split, device + ': the game script was not split');
      assert.ok(!lazy.early, device + ': the game file was fetched eagerly for a visitor');
      await page.locator('[data-landing="register"]').first().click();
      await page.waitForSelector('#authform #dob');
      for (const selector of ['button.lp-back-home', '.lang-pick button[data-lang]']) {
        const target = page.locator(selector + ':visible').first();
        const bounds = await target.boundingBox();
        assert.ok(bounds && bounds.height >= 44 && bounds.width >= 44, device + ' ' + selector + ' touch target');
      }
      const ageControl = await page.locator('#dob').evaluate(input => {
        const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 13);
        const max = cutoff.toISOString().slice(0, 10);
        const underage = new Date(cutoff.getTime() + 86400000).toISOString().slice(0, 10);
        input.value = underage;
        const rejectsUnderage = !input.validity.valid;
        input.value = max;
        return { required: input.required, max: input.max, expectedMax: max, rejectsUnderage, acceptsBoundary: input.validity.valid };
      });
      assert.ok(ageControl.required && ageControl.max === ageControl.expectedMax && ageControl.rejectsUnderage && ageControl.acceptsBoundary, device + ' age control');
      const fontOrigins = await page.evaluate(() => performance.getEntriesByType('resource').filter(r => /\/fonts(?:\.css|\/)/.test(r.name)).map(r => new URL(r.name).origin));
      assert.ok(fontOrigins.every(origin => origin === new URL(base).origin), device + ' external font request');
      // the checks below call game functions directly, so the game file must be there first
      await page.evaluate(() => new Promise((resolve, reject) => { LZ_need('game', resolve); setTimeout(() => reject(new Error('game file timeout')), 30000); }));
      if (process.env.BUILDING_ART_SMOKE === '1') {
        // Use the real building-list renderer and stylesheet with isolated fixture data.
        const fixtures = require('../assets/buildings/manifest.json').sprites;
        for (const width of [320,390,844,1280]) {
          await page.setViewportSize({width,height:844});
          for (const tribe of ['human','chicken','alien']) {
            const rows = fixtures.filter(r=>r.tribe===tribe);
            await page.evaluate(({tribe,rows})=>{
              const old = [window.buildAdvice,window.colonyScene,window.specPanel,window.renderQueue];
              try {
                window.buildAdvice=window.colonyScene=window.specPanel=window.renderQueue=()=> '';
                const buildings=rows.map((r,slot)=>({type:r.building_id,name:r.name,slot,level:9,maxLevel:20,pending:1,canBuild:true,effectNow:'Stores 19677 resources',icon:'🍯'}));
                let fixture=document.getElementById('building-art-fixture');
                if(!fixture){fixture=document.createElement('div');fixture.id='building-art-fixture';document.getElementById('app').replaceChildren(fixture);}
                fixture.innerHTML=window.renderBuildings({tribe:{key:tribe},buildings,buildable:[],lotsUsed:24,lotsTotal:24});
                fixture.querySelectorAll('.building-art-img').forEach(im=>im.loading='eager');
              } finally {
                [window.buildAdvice,window.colonyScene,window.specPanel,window.renderQueue]=old;
              }
            },{tribe,rows});
            await page.waitForFunction(()=>[...document.querySelectorAll('#building-art-fixture .building-art-img')].length===24 && [...document.querySelectorAll('#building-art-fixture .building-art-img')].every(im=>im.complete&&im.naturalWidth>0),{},{timeout:20000});
            const sizes=await page.evaluate(()=>[...document.querySelectorAll('#building-art-fixture .bli')].map(card=>{
              const a=card.querySelector('.building-art').getBoundingClientRect(), l=card.querySelector('.bli-lv').getBoundingClientRect(), t=card.querySelector('.bli-t').getBoundingClientRect();
              return {w:a.width,h:a.height,levelBelow:l.top>=a.bottom-1,textClear:t.left>=a.right-1,fits:card.scrollWidth<=card.clientWidth+2};
            }));
            assert.equal(sizes.length,24);
            for(const s of sizes)assert.ok(s.w>=40&&s.w<=56&&s.h>=34&&s.levelBelow&&s.textClear&&s.fits,device+' '+width+' '+tribe+' '+JSON.stringify(s));
          }
        }
        console.log(device+' building artwork layout: all 72 sprites loaded at 320, 390, 844 and 1280px');
        await page.setViewportSize({width:390,height:844});
        await page.evaluate(()=>{
          document.body.classList.add('in');
          document.body.classList.remove('landing');
          window.view='buildings';
          const fixture=document.createElement('div');
          fixture.style.cssText='position:fixed;inset:12px auto auto 12px;width:330px';
          fixture.innerHTML='<div class="cx-stage">'+window.colonyScene({tribe:{key:'chicken'},buildings:[],lotsTotal:21})+'</div>'+
            '<div id="tiles">'+Array.from({length:6},()=>window.moveMark('raid')).join('')+'</div>'+
            '<div class="report open"><button data-report="17">Report</button><div class="report-body">Battle details</div></div>'+
            window.juice.settings();
          const markers=fixture.querySelectorAll('[data-feel-move]');
          markers.forEach((el,index)=>{el.style.cssText='position:relative;top:auto;right:auto;display:inline-block;width:20px;height:20px;'+(index===5?'left:200vw':'');});
          document.querySelector('#app').replaceChildren(fixture);
          window.applyWorld({tribe:{key:'chicken'},forecast:{today:{key:'ion'}}});
          window.phaseFeel.watch();
        });
        try {
          await page.waitForFunction(()=>{
            const markers=[...document.querySelectorAll('[data-feel-move]')];
            return document.querySelector('.phase-ambient').getAnimations().length===1 &&
              markers.filter(el=>el.getAnimations().length).length===4 && !markers[5].getAnimations().length;
          }, {}, {timeout:8000});
        } catch (error) {
          const state=await page.evaluate(()=>({
            mode:window.juice.motion(),
            viewport:[innerWidth,innerHeight],
            elements:[...document.querySelectorAll('.cx-stage,.phase-ambient,[data-feel-move]')].map(el=>({
              rect:el.getBoundingClientRect().toJSON(), animations:el.getAnimations().length
            }))
          }));
          throw new Error(device+' phase 2 visibility: '+JSON.stringify(state), {cause:error});
        }
        assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('#sky'),'::after').animationName),'wxion');
        await page.locator('[data-juice-mode]').selectOption('low');
        await page.waitForFunction(()=>!document.querySelector('.phase-ambient').getAnimations().length &&
          [...document.querySelectorAll('[data-feel-move]')].every(el=>!el.getAnimations().length));
        assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('#sky'),'::after').animationName),'none');
        assert.ok(await page.evaluate(()=>{
          window.phaseFeel.report(17);
          return document.querySelector('.report-body').getAnimations().length===1;
        }),device+' low-intensity report reveal');
        await page.emulateMedia({reducedMotion:'reduce'});
        try {
          // Media preference changes do not have to coincide with an animation frame, but the browser only delivers the
          // change event during a rendering update: ask for a frame on every check so an idle page cannot hold it back.
          await page.waitForFunction(() => { requestAnimationFrame(() => {}); return matchMedia('(prefers-reduced-motion: reduce)').matches &&
            document.documentElement.getAttribute('data-juice') === 'off' &&
            !document.querySelector('.report-body').getAnimations().length; }, null,
          { polling: 50, timeout: 8000 });
        } catch (error) {
          const state = await page.evaluate(() => ({
            preference: matchMedia('(prefers-reduced-motion: reduce)').matches,
            mode: document.documentElement.getAttribute('data-juice'),
            hidden: document.hidden,
            reportAnimations: document.querySelector('.report-body')?.getAnimations().length
          }));
          throw new Error(device + ' reduced-motion transition: ' + JSON.stringify(state), { cause: error });
        }
        assert.deepEqual(errors,[],device+' browser runtime errors');
        console.log(device+' phase 2 motion, viewport cap, low intensity and reduced motion passed');
      }
      await context.close();
      console.log(device+' browser stale-shell recovery passed');
      if (playerCookies) {
        // a returning player: the game file comes together with the page, the colony opens, every view and the lazy sheets work
        const game = await browser.newContext({ ...devices[device] });
        await game.addCookies(playerCookies.split(/;\s*/).filter(Boolean).map(pair => { const i = pair.indexOf('='); return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base }; }));
        await game.addInitScript(() => { try { sessionStorage.setItem('marsl_play', '1'); } catch (e) {} });
        const gp = await game.newPage();
        const gameErrors = []; gp.on('pageerror', e => gameErrors.push(String(e)));
        await gp.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await gp.waitForFunction(() => window.__marslUp === 1 && document.body.classList.contains('in') && !!document.querySelector('[data-view]'), {}, { timeout: 45000 });
        const boot = await gp.evaluate(() => ({ preload: !!document.querySelector('link[rel=preload][href*="lz-game-"]') && !!document.querySelector('link[rel=preload][href*="lz-css-"]'), game: LZ_st.game === 1, css: !!document.querySelector('link[rel=stylesheet][href*="lz-css-"]') }));
        assert.ok(boot.preload && boot.game && boot.css, device + ' returning player game file: ' + JSON.stringify(boot));
        const views = await gp.evaluate(() => [...new Set([...document.querySelectorAll('nav [data-view], .nav [data-view]')].map(b => b.getAttribute('data-view')))]);
        assert.ok(views.length >= 3, device + ' game navigation: ' + views.join(','));
        for (const v of views) {
          await gp.locator('nav [data-view="' + v + '"], .nav [data-view="' + v + '"]').first().click();
          await gp.waitForTimeout(500);
        }
        await gp.evaluate(() => new Promise(resolve => { LZ_warm(); (function wait() { if (Object.keys(LZ_FILES).every(k => LZ_st[k] === 1)) return resolve(); setTimeout(wait, 100); })(); }));
        const stubs = await gp.evaluate(() => Object.keys(window).filter(k => { try { return typeof window[k] === 'function' && window[k].__lz; } catch (e) { return false; } }));
        assert.deepEqual(stubs, [], device + ' functions still waiting for a chunk');
        await gp.evaluate(() => { openSheet('overview', null); });
        await gp.waitForTimeout(400);
        assert.deepEqual(gameErrors, [], device + ' game runtime errors');
        if (!translationAuditDone && /Pixel/.test(device)) {
          // a report, not a check: every phrase the game shows in German that has no translation yet
          translationAuditDone = true;
          try {
            await gp.evaluate(() => new Promise((resolve) => { setLang('de'); setTimeout(resolve, 2000); }));
            for (const v of views) { await gp.locator('nav [data-view="' + v + '"], .nav [data-view="' + v + '"]').first().click().catch(() => {}); await gp.waitForTimeout(400); }
            const kinds = ['overview', 'account', 'auction', 'away', 'boost', 'casino', 'codex', 'commanders', 'groups', 'hero', 'holdings', 'hunt', 'marks', 'milestone', 'moves', 'powers', 'profile', 'progress', 'relics', 'sim', 'targets', 'terra', 'wallet', 'waves', 'wiki', 'market', 'main'];
            for (const k of kinds) { await gp.evaluate((k) => { try { openSheet(k, null); } catch (e) {} }, k); await gp.waitForTimeout(500); }
            const gaps = await gp.evaluate(() => Object.keys(window.trMiss || {}).sort());
            console.log('TRANSLATION_GAPS ' + gaps.length + ' ' + JSON.stringify(gaps));
          } catch (error) { console.log('TRANSLATION_GAPS skipped: ' + String(error).slice(0, 200)); }
        }
        await game.close();
        console.log(device + ' returning player: ' + views.length + ' views, all lazy chunks and no runtime errors');
      }
    } finally {await browser.close();}
  }
}
async function smoke(serverId) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'marsl-release-'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, [path.resolve(__dirname, '../dist/server.js')], {
    env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', SERVER_ID: serverId, DATA_DIR: dataDir, INVITE_CODE: 'off', ADMIN_USERS: 'SmokeTester' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = new Promise(resolve => child.once('close', resolve));
  try {
    let configResponse;
    for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt++) {
      configResponse = await fetch(base + '/api/config').catch(() => null);
      if (configResponse?.ok) break;
      await delay(100);
    }
    assert.ok(configResponse?.ok, 'Server did not start');
    const config = await configResponse.json();
    assert.equal(config.server, serverId);
    const response = await fetch(base + '/');
    assert.ok(response.ok);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const html = await response.text();
    for (const name of ['fields', 'colony', 'army', 'map', 'commander', 'board', 'chicken', 'human', 'alien']) {
      const shot = await fetch(base + '/shots/' + name + '.webp');
      assert.equal(shot.status, 200, name);
      assert.equal(shot.headers.get('content-type'), 'image/webp');
      const bytes = Buffer.from(await shot.arrayBuffer());
      assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', name);
      assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', name);
      assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, name);
    }
    const stale = await fetch(base + "/game-assets/" + "0".repeat(64) + ".js");
    assert.ok(stale.ok); assert.match(stale.headers.get("cache-control"), /no-store/);
    assert.match(stale.headers.get("content-type"), /javascript/);
    const recovery = await stale.text(); new Script(recovery); assert.match(recovery, /location.replace/);
    assert.equal((await fetch(base + "/game-assets/gtr-de-missing.js")).status, 404);
    const files = [...html.matchAll(/(?:src|href)="(\/game-assets\/([a-f0-9]{64})\.(css|js))"/g)];
    assert.deepEqual(files.map(file => file[3]), ['css', 'js']);
    for (const [, url, hash, extension] of files) {
      const asset = await fetch(base + url);
      assert.ok(asset.ok);
      assert.match(asset.headers.get('content-type'), extension === 'css' ? /text\/css/ : /javascript/);
      assert.match(asset.headers.get('cache-control'), /immutable/);
      const body = await asset.text();
      assert.equal(createHash('sha256').update(body).digest('hex'), hash);
      if (extension === 'js') { new Script(body); assert.ok(body.lastIndexOf('window.__marslUp = 1;') > body.lastIndexOf('gtrLoad(curLang(), startGame);')); }
      const cached = await fetch(base + url, { headers: { 'If-None-Match': asset.headers.get('etag'), 'Cache-Control': 'max-age=0' } });
      assert.equal(cached.status, 304);
    }

    const fontManifest = require('../dist/fonts/manifest.json');
    assert.ok(fontManifest.files.length >= 8);
    assert.equal(fontManifest.licenses.length, 4);
    const fontCssResponse = await fetch(base + '/fonts.css');
    assert.ok(fontCssResponse.ok);
    assert.match(fontCssResponse.headers.get('content-type'), /text\/css/);
    const fontCss = await fontCssResponse.text();
    assert.ok(!/https?:\/\//i.test(fontCss));
    for (const name of fontManifest.files) {
      assert.ok(fontCss.includes('/fonts/' + name), name + ' missing from fonts.css');
      const response = await fetch(base + '/fonts/' + encodeURIComponent(name));
      assert.ok(response.ok, name);
      assert.match(response.headers.get('content-type'), /font\/woff2?/);
      assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), fontManifest.sha256[name], name);
    }
    assert.equal((await fetch(base + '/fonts/not-registered.woff2')).status, 404);
    console.log(serverId + ' ' + fontManifest.files.length + ' same-origin font files and licenses verified');

    if (process.env.BUILDING_ART_SMOKE === '1') {
      const expected = require('../dist/building-art-sha256.json');
      assert.equal(Object.keys(expected).length,120+Object.keys(require('../assets/characters/manifest.json')).length);
      const entries=Object.entries(expected);
      for(let i=0;i<entries.length;i+=8){
        await Promise.all(entries.slice(i,i+8).map(async ([name,sha])=>{
          const response=await fetch(base+'/art/'+name);
          assert.ok(response.ok,name);
          assert.match(response.headers.get('content-type'),/image\/webp/);
          assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),sha,name);
        }));
      }
      console.log(serverId+' all '+Object.keys(expected).length+' managed sprite HTTP checksums passed');
    }

    async function post(route, body, cookie) {
      const response = await fetch(base + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      assert.ok(response.ok, route + ': ' + JSON.stringify(data));
      return { data, cookies: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') };
    }
    const dateYearsAgo = years => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - years); return d.toISOString().slice(0, 10); };
    const validDob = dateYearsAgo(13);
    const underageDob = new Date(validDob + 'T00:00:00Z'); underageDob.setUTCDate(underageDob.getUTCDate() + 1);
    const futureDob = new Date(); futureDob.setUTCFullYear(futureDob.getUTCFullYear() + 1);
    const invalidRegistrations = [
      ['MissingDob', undefined], ['BadDob', '2026-02-30'], ['FutureDob', futureDob.toISOString().slice(0, 10)], ['UnderageDob', underageDob.toISOString().slice(0, 10)],
    ];
    for (const [username, dob] of invalidRegistrations) {
      const response = await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ username, password: 'MarsL-Smoke-Only-7839!', ...(dob === undefined ? {} : { dob }) }) });
      assert.equal(response.status, 400, username);
      assert.ok((await response.json()).error, username);
    }
    const account = await post('/api/register', { username: 'SmokeTester', password: 'MarsL-Smoke-Only-7839!', dob: validDob });
    const hop = await post('/api/hop', { server: serverId }, account.cookies);
    const token = new URL(hop.data.url, base).searchParams.get('hop');
    assert.ok(token, 'Missing server-entry token');
    const colony = await post('/api/hop/enter', { t: token, tribe: 'human' }, account.cookies);
    const snapshot = await fetch(base + '/api/colony', { headers: { Cookie: colony.cookies } });
    assert.ok(snapshot.ok);
    assert.match(snapshot.headers.get('server-timing'), /^colony;dur=\d+\.\d+$/);
    assert.ok((await snapshot.json()).colonyId);
    assert.equal((await fetch(base + '/api/admin/system')).status, 401);
    const dashboard = await fetch(base + '/api/admin/system', { headers: { Cookie: colony.cookies } });
    assert.ok(dashboard.ok);
    const { timing } = await dashboard.json();
    assert.ok(timing.colony.count >= 1 && timing.colony.p95Ms >= 0);
    assert.ok(timing.movements.count >= 1 && timing.movements.p95Ms >= 0);
    // Real paginated HTTP routes on an isolated database, never live player data.
    const db = new DatabaseSync(path.join(dataDir, 'marsl.db'));
    try {
      db.exec('PRAGMA busy_timeout=4000');
      const u = db.prepare("SELECT id FROM users WHERE username = ?").get('SmokeTester');
      assert.ok(u);
      const msg = db.prepare("INSERT INTO messages(from_id,to_id,subject,body,created_at,seen) VALUES(?,?,?,?,?,0)");
      const report = db.prepare("INSERT INTO reports(user_id,created_at,title,icon,data,seen,filter_kind,filter_sub) VALUES(?,?,?,?,?,0,'spy','')");
      db.exec('BEGIN IMMEDIATE');
      try {
        for(let i=0;i<25;i++){
          msg.run(u.id,u.id,'Smoke message '+i,'Fixture',Date.now());
          report.run(u.id,Date.now(),'Smoke report '+i,'',JSON.stringify({mission:'scout'}));
        }
        db.exec('COMMIT');
      } catch(e){db.exec('ROLLBACK');throw e;}
      const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r=>r.name);
      for(const name of ['perf_messages_inbox','perf_reports_kind','perf_accounts_email','perf_stats_weekly']) assert.ok(indexes.includes(name),name);
      for (const table of ['accounts','pending_signups','users']) {
        const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(column => column.name);
        assert.ok(!columns.some(name => /birth|dob|age/i.test(name)), table + ' must not store birth dates');
      }
      db.prepare("INSERT INTO settings(key,value) VALUES('legal',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({name:'Owner <script>alert(1)</script>',street:'1 Example <b>Street</b>',city:'Testville',email:'legal@example.com',copyrightAgent:'Agent <img src=x onerror=alert(1)>',copyrightEmail:'dmca@example.com'}));
    } finally {db.close();}
    const legalResponse = await fetch(base + '/legal#copyright');
    assert.ok(legalResponse.ok);
    const legalHtml = await legalResponse.text();
    assert.match(legalHtml, /id="copyright"/);
    assert.match(legalHtml, /copyright\.gov\/dmca-directory/);
    assert.match(legalHtml, /birth date entered at signup is used only for the 13\+ check/i);
    assert.match(legalHtml, /does not record browsing-session replays/);
    assert.ok(legalHtml.includes('Agent &lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!legalHtml.includes('<img src=x onerror=alert(1)>'));
    const headers = { Cookie: colony.cookies };
    async function get(route) {
      const r=await fetch(base+route,{headers});assert.ok(r.ok,route+' '+r.status);return r.json();
    }
    const mail=await get('/api/messages?box=inbox');
    assert.equal(mail.inbox.length,20);assert.equal(mail.sent.length,0);assert.ok(mail.unread>=25);assert.ok(mail.next);
    const older=await get('/api/messages?box=inbox&before='+mail.next);
    assert.ok(older.inbox.length>=5);assert.ok(older.inbox.every(m=>m.id<mail.next));
    const reports=await get('/api/reports?paged=1&filter=spy');
    assert.equal(reports.reports.length,20);assert.ok(reports.counts.unread>=25);assert.ok(reports.next);
    const nextReports=await get('/api/reports?paged=1&filter=spy&before='+reports.next);
    assert.ok(nextReports.reports.length>=5);assert.ok(nextReports.reports.every(r=>r.id<reports.next));
    const ranks=await get('/api/ranking?paged=1&sort=points&page=1');
    assert.ok(ranks.players.length<=50);assert.ok(ranks.me&&ranks.me.me);assert.ok(ranks.myRank>0);
    const offers=await get('/api/market/offers');assert.ok(Array.isArray(offers.open));
    assert.equal((await fetch(base+'/api/reports?paged=1')).status,401);
    await post('/api/reports/seen',{},colony.cookies);
    const unread=await get('/api/reports?paged=1&filter=unread');
    assert.equal(unread.counts.unread,0);
    assert.match(legalHtml, /id="report-content"/);
    assert.equal((await fetch(base + '/api/dev/mail')).status, 404);
    assert.equal((await fetch(base + '/api/casino', { headers })).status, 404);
    const otherPassword = 'MarsL-Smoke-Only-7839!';
    const sender = await post('/api/register', { username: 'SafetySender', password: otherPassword, dob: validDob });
    const senderHop = await post('/api/hop', { server: serverId }, sender.cookies);
    const senderSession = await post('/api/hop/enter', {
      t: new URL(senderHop.data.url, base).searchParams.get('hop'), tribe: 'human',
    }, sender.cookies);
    const message = { to: 'SmokeTester', subject: 'Safety fixture', body: 'Reviewable message' };
    await post('/api/messages/send', message, senderSession.cookies);
    const delivered = (await get('/api/messages?box=inbox')).inbox.find(m => m.subject === message.subject);
    assert.ok(delivered);
    const forbiddenReport = await fetch(base + '/api/messages/report', {
      method: 'POST', headers: { Cookie: senderSession.cookies, 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ id: delivered.id }),
    });
    assert.equal(forbiddenReport.status, 404);
    await post('/api/messages/report', { id: delivered.id }, colony.cookies);
    await post('/api/messages/report', { id: delivered.id }, colony.cookies);
    const evidence = (await get('/api/admin/moderation')).reports.filter(r => r.message?.subject === message.subject);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].message.body, message.body);
    await post('/api/messages/block', { name: 'SafetySender', block: true }, colony.cookies);
    const blocked = await fetch(base + '/api/messages/send', {
      method: 'POST', headers: { Cookie: senderSession.cookies, 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(message),
    });
    assert.equal(blocked.status, 403);
    assert.deepEqual((await get('/api/messages?box=inbox')).blockedSenders, ['SafetySender']);
    await post('/api/messages/block', { name: 'SafetySender', block: false }, colony.cookies);
    await post('/api/messages/send', message, senderSession.cookies);
    const archive = new DatabaseSync(path.join(dataDir, 'marsl.db'));
    try {
      archive.prepare("INSERT INTO hall_of_fame (round, server, started_at, ended_at, data) VALUES (99, ?, 1, 2, ?)")
        .run(serverId, JSON.stringify({ top: [{ name: 'SafetySender', points: 100 }, { name: 'SmokeTester', points: 50 }] }));
      const erased = await post('/api/acct/delete', { password: otherPassword }, sender.cookies);
      assert.deepEqual(erased.data, { ok: true, pending: false });
      const result = JSON.parse(archive.prepare("SELECT data FROM hall_of_fame WHERE round = 99").get().data);
      assert.deepEqual(result.top.map(row => row.name), ['Deleted player', 'SmokeTester']);
      assert.equal(archive.prepare("SELECT id FROM accounts WHERE username = 'SafetySender'").get(), undefined);
      assert.equal(archive.prepare("SELECT COUNT(*) AS n FROM player_reports WHERE message_id = ?").get(delivered.id).n, 0);
    } finally { archive.close(); }
    if (process.env.BROWSER_SMOKE === '1') await browserSmoke(base, colony.cookies);
    console.log(serverId + ' ' + config.version + ' boot, assets, authenticated pages, indexes, unread bulk action and owner timings passed');
  } catch (error) {
    console.error(output.replace(/Owner code:.*$/gm, 'Owner code: [redacted]'));
    throw error;
  } finally {
    child.kill();
    await exited;
    rmSync(dataDir, { recursive: true, force: true });
  }
}

(async () => {
  for (const serverId of ['open-test', 'classic', 'speed-test']) await smoke(serverId);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
