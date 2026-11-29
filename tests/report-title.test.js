const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../client/game-page.js'),'utf8');
const css=fs.readFileSync(path.join(__dirname,'../client/game.css'),'utf8');
const start=source.indexOf('function battlePreviewParts(r) {');
const end=source.indexOf('// owners of a battle',start);
const parts=vm.runInNewContext(source.slice(start,end)+'; battlePreviewParts');
test('battle preview keeps complete names and correct action/side',()=>{
  const data={attacker:{name:'New Colony'},defender:{name:'Scorpion Nest'},mission:'attack'};
  assert.equal(Array.from(parts({data})).join('|'),'New Colony|attacks|Scorpion Nest');
  assert.equal(Array.from(parts({data:{...data,mission:'raid'}})).join('|'),'New Colony|raids|Scorpion Nest');
  assert.equal(Array.from(parts({data:{...data,side:'defender'}})).join('|'),'Scorpion Nest|defends against|New Colony');
  assert.equal(Array.from(parts({data:{...data,mission:'scout',side:'defender'}})).join('|'),'New Colony|scouts|Scorpion Nest');
  assert.equal(parts({data:{mission:'trade'}}),null);
});
test('report title spans both metadata columns and both stylesheets agree',()=>{
  const marker='/* Compact report header: title and metadata use independent rows. */';
  const block=css.slice(css.indexOf(marker),css.indexOf('.stash-origin',css.indexOf(marker)));
  assert.ok(block.startsWith(marker));
  assert.ok(source.includes(block));
  assert.match(block,/grid-column:1 \/ -1; grid-row:1/);
  assert.match(block,/\.report-target \{ flex:0 0 auto/);
  assert.match(block,/\.report-meta \{ grid-column:2; grid-row:2/);
  assert.match(block,/\.report-party \{ min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap/);
  assert.ok(source.includes('esc(parts[2])'));
});
