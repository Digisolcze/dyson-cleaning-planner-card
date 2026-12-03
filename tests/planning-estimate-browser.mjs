import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { previewServer } from '../scripts/preview.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const server = previewServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL ? {channel:process.env.BROWSER_CHANNEL} : {})});
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('#card .room').first().waitFor();
  await page.evaluate(()=>{
    const c=demo.card;
    const map=String(c.adapter.mapId(demo.hass,c.config.entity));
    const rooms=c.model.rooms.slice(0,2);
    demo.hass.states[c.model.cameraEntity].attributes.room_areas={map_id:map,unit:'m\u00b2',rooms:Object.fromEntries(rooms.map((r,i)=>[r.roomId,[4.6,8.8][i]]))};
    c.selected=rooms.map(r=>r.key??r.entity);
    c.settingDraft=Object.fromEntries(rooms.map(r=>[r.roomId,{cleaning_mode:'Vacuum',mop_repetitions:'One Pass'}]));
    c.updateDirty();c.render();
  });
  for(const width of [375,482,900]) for(const language of ['en','de','nl','fr']) {
    await page.setViewportSize({width,height:1100});
    await page.evaluate(language=>{demo.card.config.language=language;demo.card.render();},language);
    assert.match(await page.locator('#card .planning-estimate').innerText(),/17/);
    const metrics=await page.locator('#card .summary-line').evaluate(el=>{
      const count=el.querySelector('.planning-count'), status=el.querySelector('.status');
      const a=count.getBoundingClientRect(),b=status.getBoundingClientRect();
      return {overflow:el.scrollWidth>el.clientWidth+1,overlap:a.right>b.left+1,height:el.getBoundingClientRect().height};
    });
    assert.equal(metrics.overflow,false,`${width} ${language}: overflow`);
    assert.equal(metrics.overlap,false,`${width} ${language}: overlap`);
    assert.ok(metrics.height<32,`${width} ${language}: summary wraps`);
  }
  await page.evaluate(()=>{demo.card.settingDraft[demo.card.model.rooms[0].roomId].mop_repetitions='Two Passes';demo.card.render();});
  assert.equal(await page.locator('#card .planning-estimate').count(),0);
  console.log('Planning estimate browser checks passed (375/482/900px, four languages).');
} finally { await browser?.close(); await new Promise(resolve=>server.close(resolve)); }
