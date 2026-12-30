import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createEncoder, ownedCaptures } from '../encoder.mjs';

// Tiny synthetic 16 × 8 red canvas.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAFElEQVR4nGP8x0AaYCFR/agGogAAnIEBHK1qVCUAAAAASUVORK5CYII=', 'base64');
const still = { width: 16, height: 8, count: 1, name: '../Garden 4×5' };

async function setup(t, canStart) {
    const dir = await mkdtemp(join(tmpdir(), 'splat-encoder-'));
    const output = join(dir, 'results/Photography');
    const encode = createEncoder(output, canStart);
    const server = createServer(encode);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await rm(dir, { recursive: true, force: true });
    });
    async function post(action, data, status = 200) {
        const image = Buffer.isBuffer(data);
        const result = await fetch(`http://127.0.0.1:${server.address().port}/capture/${action}`, {
            method: 'POST',
            headers: { 'Content-Type': image ? 'image/png' : 'application/json' },
            body: image ? data : JSON.stringify(data),
        });
        const json = await result.json();
        assert.equal(result.status, status, json.error);
        if (status !== 200) assert.ok(json.error);
        return json;
    }
    return { dir, output, post, encode };
}

test('reject invalid sizes, missing frames, wrong pixels and out-of-order requests', async t => {
    const { output, post } = await setup(t);
    await post('start', { ...still, count: 2 }, 400);
    await post('start', { ...still, count: 144, width: 15 }, 400);
    await post('start', { ...still, height: 1e6 }, 400);
    const { id } = await post('start', { ...still, width: 10 });
    await post(id + '/1', png, 409);
    await post(id + '/0', png, 400);
    await post(id + '/finish', undefined, 409);
    await post(id + '/cancel');
    await post(id + '/0', png, 404);
    assert.deepEqual(await readdir(output), []);
});

test('same name and pose create separate lossless stills', async t => {
    const { dir, output, post } = await setup(t);
    for (let i = 0; i < 2; ++i) {
        const { id } = await post('start', still);
        await post(id + '/0', png.subarray(0, -1), 400);
        await post(id + '/0', png);
        await post(id + '/0', png, 409);
        const { path } = await post(id + '/finish');
        assert.match(path, /^results\/Photography\/[^/]+Garden-4-5-[^/]+\/still.png$/);
        assert.deepEqual(await readFile(join(dir, path)), png);
        await post(id + '/cancel', undefined, 404);
    }
    assert.equal((await readdir(output)).length, 2);
});

test('reserve the scene during startup and release it on refusal, cancellation or finish', async t => {
    const { output, post, encode } = await setup(t, async scene => {
        assert.ok(encode.busy(scene));
        return scene !== 'Preview';
    });
    for (const scene of ['../High', 'High ', ['Preview'], null]) await post('start', { ...still, scene }, 400);
    await post('start', { ...still, scene: 'Preview' }, 409);
    assert.ok(!encode.busy('Preview'));
    const scene = 'wide-high-20260101-010203-aB34D9';
    for (const action of ['cancel', 'finish']) {
        const { id } = await post('start', { ...still, scene });
        await post(id + '/finish', undefined, 409);
        assert.ok(encode.busy(scene) && !encode.busy('High'));
        await post(id + '/0', png);
        await post(id + '/' + action);
        assert.ok(!encode.busy(scene));
        assert.equal((await readdir(output)).length, action === 'cancel' ? 0 : 1);
    }
});

test('only tagged exports of selected scenes are eligible, and links or unrelated files protect the folder', async t => {
    const { dir, output, post } = await setup(t);
    const scene = 'scene-1234567890abcdef';
    const ids = new Set([scene]);
    const selected = () => ownedCaptures(output, ids);
    assert.deepEqual(await selected(), []);
    async function save(scene) {
        const { id } = await post('start', { ...still, scene });
        await post(id + '/0', png);
        const { path } = await post(id + '/finish');
        return dirname(join(dir, path));
    }
    const folder = await save(scene);
    const other = await save('High');
    await save(); // Legacy capture with the very same label.
    assert.deepEqual(await selected(), [folder]);
    assert.deepEqual((await ownedCaptures(output, new Set([scene, 'High']))).sort(), [folder, other].sort());
    const raw = join(folder, 'camera.mov');
    await writeFile(raw, 'camera original');
    assert.deepEqual(await selected(), []);
    await rename(raw, join(dir, 'camera.mov'));
    const marker = join(folder, '.scene-owner.json');
    const outside = join(dir, 'owner');
    await rename(marker, outside);
    await symlink(outside, marker);
    assert.deepEqual(await selected(), []);
    await unlink(marker);
    await rename(outside, marker);
    await rename(folder, outside);
    await symlink(outside, folder);
    assert.deepEqual(await selected(), []);
    await unlink(folder);
    await rename(outside, folder);
    await rename(output, outside);
    await symlink(outside, output);
    assert.deepEqual(await selected(), []);
    await post('start', { ...still, scene }, 409);
    assert.equal(await readFile(join(dir, 'camera.mov'), 'utf8'), 'camera original');
});

async function movie(post, scene) {
    const { id } = await post('start', { ...still, count: 144, scene });
    for (let i = 0; i < 144; ++i) await post(id + '/' + i, png);
    return id + '/finish';
}

test('missing FFmpeg retains every numbered frame', async t => {
    const { dir, post } = await setup(t);
    const finish = await movie(post);
    const original = process.env.PATH;
    process.env.PATH = dir;
    try {
        const { path, warning } = await post(finish);
        assert.match(warning, /FFmpeg unavailable/);
        const frames = await readdir(join(dir, path));
        assert.equal(frames.length, 144);
        assert.ok(frames.includes('frame-000.png') && frames.includes('frame-143.png'));
    } finally {
        process.env.PATH = original;
    }
});

test('H.264 output has 144 frames at 24 fps and no audio', async t => {
    const encoders = spawnSync('ffmpeg', ['-encoders'], { encoding: 'utf8' }).stdout;
    if (!encoders?.includes('libx264 ') || spawnSync('ffprobe', ['-version']).status !== 0) {
        return t.skip('Requires FFmpeg with libx264 and ffprobe');
    }
    const { dir, output, post } = await setup(t);
    const { path, warning } = await post(await movie(post, 'Preview'));
    assert.equal(warning, undefined);
    assert.deepEqual(await ownedCaptures(output, new Set(['Preview'])), [dirname(join(dir, path))]);
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json',
        '-show_streams', join(dir, path)]));
    assert.equal(streams.length, 1);
    const { codec_name, avg_frame_rate, nb_frames, duration } = streams[0];
    assert.deepEqual([codec_name, avg_frame_rate, nb_frames, Number(duration)], ['h264', '24/1', '144', 6]);
});
