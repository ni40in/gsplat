import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';
import { isSceneId } from './scene-id.mjs';

const run = promisify(execFile);
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
export const captureOwnerFile = '.scene-owner.json';
const validCount = n => n === 1 || (Number.isInteger(n) && n >= 2*24 && n <= 30*24);

function check(valid, error, status = 400) {
    if (!valid) throw Object.assign(new Error(error), { status });
}

async function body(req, type, limit) {
    check(req.headers['content-type']?.split(';')[0] === type, `Expected ${type}`, 415);
    check(!(Number(req.headers['content-length']) > limit), 'Request too large', 413);
    const parts = [];
    let bytes = 0;
    for await (const part of req.iterator({ destroyOnReturn: false })) {
        bytes += part.length;
        check(bytes <= limit, 'Request too large', 413);
        parts.push(part);
    }
    return Buffer.concat(parts, bytes);
}

// Canvas PNGs should have one IHDR, pixel data and a final IEND. Check chunk
// boundaries and CRCs before advancing the frame counter, without inflating RGB.
function checkPng(data, { width, height }) {
    check(data.subarray(0, 8).equals(pngSignature), 'Expected a PNG');
    let pixels = false;
    for (let i = 8; i + 12 <= data.length;) {
        const size = data.readUInt32BE(i);
        const end = i + 8 + size;
        const type = data.toString('latin1', i + 4, i + 8);
        check(end + 4 <= data.length && crc32(data.subarray(i + 4, end)) === data.readUInt32BE(end),
            'Damaged PNG chunk');
        check((i === 8) === (type === 'IHDR'), 'Invalid PNG header');
        if (type === 'IHDR') {
            check(size === 13 && data.readUInt32BE(16) === width && data.readUInt32BE(20) === height,
                `Expected a ${width} × ${height} frame`);
        }
        if (type === 'IDAT' && size) pixels = true;
        if (type === 'IEND') {
            check(size === 0 && pixels && end + 4 === data.length, 'Invalid PNG end');
            return;
        }
        i = end + 4;
    }
    check(false, 'Incomplete PNG');
}

function filename(job, index) {
    return job.count === 1 ? 'still.png' : `frame-${String(index).padStart(3, '0')}.png`;
}

async function captureRoot(root, create = false) {
    for (const dir of [dirname(root), root]) {
        if (create) await mkdir(dir, { recursive: true });
        const info = await lstat(dir).catch(e => { if (e.code !== 'ENOENT') throw e; });
        if (!info?.isDirectory()) return false;
    }
    return true;
}

// Labels are user-supplied. Keep legacy exports, renamed copies and folders
// containing anything other than the encoder's own files.
export async function ownedCaptures(outputRoot, ids) {
    const root = resolve(outputRoot);
    const paths = [];
    if (!ids.size || !await captureRoot(root)) return paths;
    for (const item of await readdir(root, { withFileTypes: true })) {
        if (!item.isDirectory() || !/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-.+-[a-zA-Z0-9]{6}$/.test(item.name)) continue;
        const dir = join(root, item.name);
        const marker = join(dir, captureOwnerFile);
        const info = await lstat(marker).catch(e => { if (e.code !== 'ENOENT') throw e; });
        if (!info?.isFile() || info.size > 512) continue;
        const { scene, folder, count } = await readFile(marker, 'utf8').then(JSON.parse).catch(() => null) ?? {};
        if (!isSceneId(scene) || !ids.has(scene) || folder !== item.name.normalize() || !validCount(count)) continue;
        const expected = new Set([captureOwnerFile]);
        for (let i = 0; i < count; ++i) expected.add(filename({ count }, i));
        if (count > 1) expected.add('proof.mp4');
        const contents = await readdir(dir, { withFileTypes: true });
        if (contents.every(f => f.isFile() && expected.has(f.name))) paths.push(dir);
    }
    return paths;
}

async function finish(job) {
    const folder = `results/Photography/${basename(job.dir)}`;
    if (job.count === 1) return { path: `${folder}/still.png` };
    try {
        // Keep the ordered lossless frames even if the encoder is unavailable.
        // Specify the YUV matrix explicitly and retain the canvas sRGB transfer.
        await run('ffmpeg', [
            '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-xerror',
            '-f', 'image2', '-framerate', '24', '-start_number', '0', '-c:v', 'png',
            '-i', 'frame-%03d.png', '-frames:v', String(job.count), '-an',
            '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
            '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1',
            '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '15', '-preset', 'fast',
            '-movflags', '+faststart', 'proof.mp4',
        ], { cwd: job.dir });
        return { path: `${folder}/proof.mp4` };
    } catch (error) {
        const why = error.code === 'ENOENT' ? 'FFmpeg unavailable' : 'MP4 encoding failed';
        if (error.stderr) console.warn(error.stderr);
        return { path: folder, warning: `${why}. Saved all ${job.count} PNG frames.` };
    }
}

// The loopback server checks Host and Origin before dispatch here. The caller
// supplies the local results/Photography directory, never a path from the page.
export function createEncoder(outputRoot, canStart) {
    const jobs = new Map();
    async function handle(req) {
        check(req.method === 'POST', 'Use POST', 405);
        if (req.url === '/capture/start') {
            const raw = await body(req, 'application/json', 4096);
            let spec;
            try { spec = JSON.parse(raw.toString()); }
            catch { check(false, 'Invalid JSON'); }
            const { width, height, count, name = 'capture', scene } = spec ?? {};
            check(validCount(count) && typeof name === 'string', 'Invalid capture settings');
            check(scene === undefined || isSceneId(scene), 'Invalid scene');
            check([width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) &&
                width * height <= 16777216, 'Invalid image dimensions');
            check(count === 1 || !(width % 2 || height % 2), 'Movie dimensions must be even');
            const label = name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 48);
            const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
            const id = randomUUID();
            const job = { scene, width, height, count, next: 0 };
            // Reserve the scene before checking availability, through the last disk write.
            jobs.set(id, job);
            try {
                if (scene && canStart) check(await canStart(scene), 'Scene no longer available', 409);
                check(await captureRoot(outputRoot, true), 'Invalid capture directory', 409);
                job.dir = await mkdtemp(join(outputRoot, `${time}-${label || 'capture'}-`));
                if (scene) {
                    const owner = { scene, folder: basename(job.dir).normalize(), count };
                    await writeFile(join(job.dir, captureOwnerFile), JSON.stringify(owner), { flag: 'wx' });
                }
                return { id };
            } catch (error) {
                if (job.dir) await rmdir(job.dir).catch(() => {});
                jobs.delete(id);
                throw error;
            }
        }
        const [, id, action] = /^\/capture\/([a-f0-9-]+)\/(finish|cancel|\d+)$/.exec(req.url) ?? [];
        const job = jobs.get(id);
        check(job, 'Unknown capture', 404);
        check(!job.busy, 'Capture busy', 409);
        if (action === 'finish') check(job.next === job.count, 'Capture incomplete', 409);
        job.busy = true;
        try {
            if (action === 'cancel') {
                // Remove only the files that this session wrote.
                for (let i = 0; i < job.next; ++i) await unlink(join(job.dir, filename(job, i)));
                if (job.scene) await unlink(join(job.dir, captureOwnerFile));
                await rmdir(job.dir);
                return {};
            }
            if (action === 'finish') return await finish(job);
            check(job.next < job.count && action === String(job.next), 'Frame out of order', 409);
            const data = await body(req, 'image/png', 5 * job.width * job.height + 65536);
            checkPng(data, job);
            await writeFile(join(job.dir, filename(job, job.next)), data, { flag: 'wx' });
            ++job.next;
            return {};
        } finally {
            if (action === 'cancel' || action === 'finish') jobs.delete(id);
            job.busy = false;
        }
    }
    const encode = async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        try {
            res.end(JSON.stringify(await handle(req)));
        } catch (error) {
            req.resume();
            res.statusCode = error.status ?? 500;
            res.end(JSON.stringify({ error: error.message }));
        }
    };
    encode.busy = scene => Array.from(jobs.values()).some(job => job.scene === scene);
    return encode;
}
