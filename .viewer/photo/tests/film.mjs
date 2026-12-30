// Run with node .viewer/photo/tests/film.mjs. Chrome runs offline.
import { readFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({channel: 'chrome', headless: true});
try {
    const page = await browser.newPage({offline: true});
    page.on('console', m => console.log(m.text()));
    const code = await readFile(new URL('../film.mjs', import.meta.url), 'utf8');
    const stats = await page.evaluate(async code => {
        const { Film } = await import(URL.createObjectURL(new Blob([code], {type:'text/javascript'})));
        const canvas = () => document.createElement('canvas');
        const src = canvas(), out = canvas();
        const film = new Film(out);
        const gl = src.getContext('webgl2', {alpha:false});
        const draw = (x, y, w, h, r, g, b) => {
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(x, y, w, h);
            gl.clearColor(r, g, b, 1);
            gl.clear(gl.COLOR_BUFFER_BIT);
        };
        const flat = {film:true, monochrome:false, saturation:1,
            warmth:0, shoulder:0, cornerLoss:0, halation:0, veil:0, grain:0,
            grainSize:1.35};
        const legacy = {frame:true,gate:1,border:.038,cornerRadius:.042};
        function render(options = {}, seed = 0, sun = null) {
            film.render(src, {...flat, ...options}, seed, sun);
            const bytes = new Uint8Array(4 * out.width * out.height);
            const ctx = film.gl;
            ctx.readPixels(0, 0, out.width, out.height, ctx.RGBA, ctx.UNSIGNED_BYTE, bytes);
            if (ctx.getError()) throw Error('WebGL film error');
            return bytes;
        }
        src.width = 511;
        src.height = 577;
        draw(0,0,511,577,.12,.58,.91);
        draw(0,0,160,40,.76,.98,.17);
        const raw = new Uint8Array(4 * 511 * 577);
        gl.readPixels(0, 0, 511, 577, gl.RGBA, gl.UNSIGNED_BYTE, raw);
        const neutral = render();
        const unchanged = render({...legacy, film:false, monochrome:true,grain:.5,cornerLoss:.8});
        const grade = {warmth:.3, monochrome:true,halation:.12,veil:.015,grain:.02};
        const mono = render(grade);
        const oldLook = render({...grade,...legacy});
        const stats = {
            neutral: raw.every((v,i) => neutral[i] === v),
            bypass: raw.every((v,i) => unchanged[i] === v),
            mono: mono.every((v,i) => i%4!==0 || (v===mono[i+1] && v===mono[i+2])),
            legacyIgnored: mono.every((v,i)=>v===oldLook[i])
        };
        src.width = 864;
        src.height = 1080;
        draw(0,0,864,1080,.5,.5,.5);
        const a = render({grain:.021});
        const b = render({grain:.021});
        const c = render({grain:.021}, 1);
        stats.rms = Math.sqrt(a.reduce((s,v,i) => s+(i%4===0 ? (v-128)**2 : 0), 0) * 4 / a.length)/255;
        stats.repeats = a.every((v,i) => v === b[i]);
        stats.varies = a.some((v,i) => v !== c[i]);
        const vignette = render({cornerLoss:.4,...legacy});
        stats.vignette = [vignette[0],vignette[4*(540*864)],vignette[4*(540*864+432)]];
        draw(0,0,864,1080,0,0,0);
        draw(432,0,432,1080,1,1,1);
        const neutralLight = render();
        const white = 4*(540*864+612);
        stats.continuity = [-.0001,0,.0001].map(exposure=>render({exposure})[white]);
        const sun = {x:.25,y:.5,visibility:1};
        const center = 4*(540*864+216);
        stats.flare = [0,.5,1].map(visibility=>render({flare:.3},0,{...sun,visibility})[center]);
        stats.blocked = render({flare:1},0,{...sun,visibility:0}).every((v,i)=>v===neutralLight[i]);
        const glow = render({halation:.12, veil:.015});
        const pixel = x => Array.from(glow.subarray((864*540+x)*4,(864*540+x)*4+3));
        stats.narrow = pixel(429);
        stats.broad = pixel(411);
        stats.shadows = pixel(240);
        src.width=512;
        src.height=640;
        draw(0,0,512,640,.5,.5,.5);
        stats.edgeToEdge=render(legacy,48).every((v,i)=>v===(i%4===3 ? 255 : 128));
        film.destroy();
        return stats;
    }, code);
    console.log(stats);
    for (const key of ['neutral','bypass','mono','repeats','varies','legacyIgnored','edgeToEdge']) assert.ok(stats[key],key);
    const [corner,side,center]=stats.vignette;
    assert.ok(corner>90 && corner<side && side<center && center===128);
    assert.deepEqual(stats.continuity,[255,255,255]);
    assert.ok(stats.blocked && stats.flare[0]===0 && stats.flare[1]>0 && stats.flare[2]>stats.flare[1]);
    assert.ok(Math.abs(stats.rms - .021)<.001);
    assert.ok(stats.narrow[0] > stats.narrow[1] && stats.narrow[1] > stats.narrow[2]);
    assert.ok(stats.broad[0] > 0 && stats.broad[0] < stats.narrow[0]);
    assert.deepEqual(stats.shadows,[0,0,0]);
} finally {
    await browser.close();
}
