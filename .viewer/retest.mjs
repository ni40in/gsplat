/** Run with node .viewer/check.mjs scene.html NEW_SCREENSHOT_DIR [WIDTH HEIGHT] */
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [file, out, width = '1000', height = '750', viewsPath] = process.argv.slice(2);
if (!file?.endsWith('.html') || !out) throw Error('Expected local HTML file and fresh directory for captures');
const viewport = {width: Number(width), height: Number(height)};
mkdirSync(out);
const browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run']
});
try {
    const context = await browser.newContext({offline: true, serviceWorkers: 'block', viewport});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message.slice(0, 400)); console.error(errors.at(-1)); });
    page.on('console', msg => {
        if (msg.type() === 'error') errors.push(msg.text().slice(0, 400));
        console.log(msg.type(), msg.text().slice(0, 400));
    });
    page.on('request', request => {
        if (/^(https?|wss?):/.test(request.url())) errors.push('Remote URL requested');
    });
    const url = pathToFileURL(file);
    if (process.env.WEBGL === '1') url.search = 'webgl';
    await page.goto(url.href, {timeout: 120000});
    await page.waitForFunction(() => !!window.app, null, {timeout: 120000});
    // The viewer's public camera methods are available while its debug panel is visible.
    // Send the pair together, so the D key never changes the camera between frames.
    const toggleDebug = () => page.evaluate(() => {
        for (const type of ['keydown', 'keyup']) {
            window.dispatchEvent(new KeyboardEvent(type, {code: 'KeyD', key: 'D', ctrlKey:true, shiftKey:true}));
        }
    });
    await toggleDebug();
    await page.waitForFunction(() => typeof window.getCameraState === 'function', null, {timeout: 5000});
    await page.waitForTimeout(1400);
    const start = await page.evaluate(() => ({
        camera: window.getCameraState(), renderer: window.app.graphicsDevice.deviceType,
        pausedByDefault: window.sse.options.noanim,
        horizontalFov: window.app.root.findComponent('camera').horizontalFov
    }));
    console.log(start);
    await toggleDebug();
    await page.addStyleTag({content: '.sse-viewer .sse-ui { display: none !important; }'});
    const poses = {};
    async function capture(name) {
        poses[name] = await page.evaluate(() => {
            const camera = window.app.root.findComponent('camera');
            const e = camera.entity;
            return {position: e.getPosition().toArray(), fov: camera.fov,
                axes: [e.right.toArray(), e.up.mulScalar(-1).toArray(), e.forward.toArray()]};
        });
        await page.screenshot({path: join(out, name + '.png')});
    }
    await capture('initial');
    await toggleDebug();
    // Move the eye by 3% of the focus distance to camera-right, with no change in gaze.
    await page.evaluate(() => {
        const c = window.getCameraState();
        const right = window.app.root.findComponent('camera').entity.right;
        c.position = c.position.map((p,i) => p + [right.x,right.y,right.z][i] * c.distance * 0.03);
        window.setCameraState({...c, mode: 'fly'});
    });
    await page.waitForTimeout(1200);
    const moved = await page.evaluate(() => window.getCameraState());
    console.log('After lateral move', moved);
    await toggleDebug();
    await capture('offset');
    if (JSON.stringify(start.camera.position) === JSON.stringify(moved.position)) errors.push('Camera did not move');
    if (viewsPath) {
        const views = JSON.parse(readFileSync(viewsPath,'utf8'));
        const above = structuredClone(views.initial.state);
        above.position[1] += 0.05 * above.distance;
        views.above = {state: above};
        for (const [name, {state}] of Object.entries(views)) {
            if (name === 'initial') continue;
            if (!/^[a-z]+$/.test(name)) throw Error('Invalid capture name');
            await toggleDebug();
            await page.evaluate(s => window.setCameraState(s), state);
            await page.waitForTimeout(2100);
            await toggleDebug();
            await capture(name);
        }
    }
    const report = {browser: browser.version(), offline: true, viewport, start, moved, poses, errors};
    writeFileSync(join(out,'report.json'), JSON.stringify(report,null,2)+'\n');
    if (errors.length) throw Error('Offline viewer check failed. See report.json');
} finally {
    await browser.close();
}
