// Rebuild the static demo PNGs/calibration after changing their SVG sources.
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {previewServer} from './preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const server=previewServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/preview/map.svg`);
  const maps={};
  for(const [key,source] of [['ground','map.svg'],['upper','map-upper.svg']]) {
    const rendered=await page.evaluate(async source=>{
      const image=new Image();image.src=`/preview/${source}`;await image.decode();
      const canvas=document.createElementNS('http://www.w3.org/1999/xhtml','canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      canvas.getContext('2d').drawImage(image,0,0);
      return {width:canvas.width,height:canvas.height,png:canvas.toDataURL('image/png').split(',')[1]};
    },source);
    const bytes=Buffer.from(rendered.png,'base64'),image=`map-${key}.png`;
    await writeFile(new URL(`../preview/${image}`,import.meta.url),bytes);
    maps[key]={image,calibration:{version:1,units:'m',image_width:rendered.width,image_height:rendered.height,
      pixels_per_metre:80,padding:40,min_x:0,max_y:(rendered.height-80)/80,image_sha256:createHash('sha256').update(bytes).digest('hex')}};
  }
  await writeFile(new URL('../preview/maps.json',import.meta.url),JSON.stringify(maps,null,2)+'\n');
  console.log('Built both preview PNGs and matching calibration metadata.');
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
