// Adapt the *served copy* of a pinned single-file SuperSplat export. The data URL,
// loader, picker, input controllers, sorting worker and stock shaders stay local.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createEncoder } from './encoder.mjs';
import { createSceneJobs } from './scene-jobs.mjs';
import { originals } from './scene-id.mjs';
import { home } from './home.mjs';

const root = resolve(import.meta.dirname, '../..');
const scenes = createSceneJobs(root,id=>encode.busy(id));
const encode = createEncoder(join(root, 'results/Photography'),id=>scenes.canCapture(id));
const openProjects = process.argv.includes('--open');
let address, origin;
const assets = new Set(['app.mjs','lens.mjs','fisheye.mjs','settings.mjs','focus.mjs','film.mjs','motion.mjs',
  'panel.mjs','panel.css','studies.mjs','aperture.mjs','timeline.mjs','projects.mjs','new-scene.mjs','training.mjs','footage.mjs','cleanup.mjs','eraser.mjs','oversized.mjs']);

function companion(original, scene) {
  let html = original;
  function replace(anchor, replacement) {
    if (html.split(anchor).length !== 2) throw Error('Unsupported viewer hook ' + anchor);
    html = html.replace(anchor, () => replacement);
  }
  try {
    if (!html.includes('var version = "1.44.0";') || !html.includes('const version$1 = "2.24.3";'))
      throw Error('Expected SuperSplat 1.44.0 with PlayCanvas 2.24.3');
    for (const kind of ['script','style','connect','img']) replace(kind + '-src ', kind + "-src 'self' ");
    replace('<title>SuperSplat Viewer</title>', '<title>' + scene + ' · Photography</title><link rel="stylesheet" href="/panel.css">');
    // Keep the companion on the sorted WebGL path. Never accept URL asset overrides.
    replace('            const url = new URL(location.href);', "const url = new URL('/?webgl&stochastic=off', location.href);");
    replace('window.app = app;', `window.app = app;
            window.photoRig = { viewer:this, app, camera, state, Quat, Vec3,
                maskTexture:(w,h,data)=>Texture.createDataTexture2D(graphicsDevice,'Cleanup',w,h,PIXELFORMAT_R8,[data]),
                chunks:ShaderChunks.get(graphicsDevice, 'glsl'), patchGsplatVSGlsl, patchGsplatPickGlsl,
                scene:'${scene}', readPose:()=>captureCameraState(this.cameraManager,state),
                setPose:s=>restoreCameraState(this.cameraManager,state,s) };`);
    replace('const linkStatus = gl.getProgramParameter(glProgram, gl.LINK_STATUS);',
      `const linkStatus = gl.getProgramParameter(glProgram, gl.LINK_STATUS);
       if (this._vsource?.includes('photoLens')) {
         window.dispatchEvent(new CustomEvent('photo-shader', {detail:linkStatus}));
       }`);
    // The viewer caches the last pick by camera pose. A background cut
    // changes visible geometry without necessarily moving that camera.
    replace('const cacheCamera = createPickCameraSnapshot();',
      'const cacheCamera = createPickCameraSnapshot(); this.invalidateCleanup = () => { cacheValid = false; };');
    replace('renderView: () => activePicker().renderView(),',
      'renderView: () => activePicker().renderView(), invalidateCleanup: () => enginePicker?.invalidateCleanup(),');
    // Both the depth buffer and its asynchronous readback belong to the
    // projection at render time. Keep that projection with the camera.
    replace('captureCameraSnapshot(camera, cacheCamera);',
      'captureCameraSnapshot(camera, cacheCamera); cacheCamera.fisheye = window.photoRig?.fisheye;');
    replace('cacheCamera.projection === cam.projection);',
      'cacheCamera.projection === cam.projection && cacheCamera.fisheye === window.photoRig?.fisheye);');
    replace('snapshot.projection = cacheCamera.projection;',
      'snapshot.projection = cacheCamera.projection; snapshot.fisheye = cacheCamera.fisheye;');
    replace('viewProjMat.transformVec4(vec4, vec4);',
      'camera.fisheye?.unproject(vec4, camera.projectionMatrix.data); viewProjMat.transformVec4(vec4, vec4);');
    // Let the viewer see every pointer event for dragging, but consume the
    // navigation click and any immediate second tap at the focus site.
    replace('const delay = Math.max(0, now - this._lastTap.time);',
      `const delay = Math.max(0, now - this._lastTap.time);
        if (window.photoRig?.picking || (now - this.photoTap < 300 &&
            Math.hypot(event.clientX-this._lastTap.x,event.clientY-this._lastTap.y) < 8)) {
            this.photoTap = now;
            this._lastTap = {x:event.clientX, y:event.clientY, time:0};
            this._suppressClick = true;
            return;
        }`);
    // CSS continues to define the crop. Only the backing pixels change on export.
    replace('resizeCanvas(canvas, cssSize, quality.resolutionScale);',
      `const size = window.photoRig?.output;
        if (size) {
            if (canvas.width !== size.width) canvas.width = size.width;
            if (canvas.height !== size.height) canvas.height = size.height;
        }
        else resizeCanvas(canvas, cssSize, quality.resolutionScale);`);
    replace('if (this.inputController && this.cameraManager) {',
      `if (window.photoRig?.shot || window.photoRig?.eraserPose) {
                applyCamera(window.photoRig.shot || window.photoRig.eraserPose);
                return;
            }
            if (this.inputController && this.cameraManager) {`);
    replace('</body>', '<script type="module" src="/app.mjs"></script></body>');
    return html;
  } catch (error) {
    console.error(error);
    return original.replace('</body>', '<strong style="position:fixed;top:10px;left:10px;background:#222;color:white;z-index:500">Photography unavailable for this viewer version. Showing Original.</strong></body>');
  }
}

const server=http.createServer(async (req, res) => {
  const send = (status, type, body) => {
    res.writeHead(status, {'Content-Type': type, 'Cache-Control':'no-store',
      'Cross-Origin-Resource-Policy':'same-origin', 'X-Frame-Options':'DENY', 'X-Content-Type-Options':'nosniff'});
    res.end(body);
  };
  const reject = () => send(403,'text/plain','Local access only');
  if (req.headers.host !== address || (req.headers.origin && req.headers.origin !== origin)) return reject();
  if (req.url==='/scenes' || req.url.startsWith('/scenes/')) {
    if (req.method!=='GET' && req.headers.origin!==origin) return reject();
    if (req.url==='/scenes' && req.method==='GET' && process.platform==='darwin') {
      res.setHeader('X-Photography-Lidar','1');
      res.setHeader('X-Photography-Lidar-Poses','1');
      res.setHeader('X-Photography-Progressive','1');
    }
    const preview=/^\/scenes\/([\w-]+)\/preview$/.exec(req.url);
    if (preview && req.method==='GET') {
      const image=await scenes.preview(preview[1]).catch(()=>null);
      return send(image?200:204,'image/jpeg',image);
    }
    return scenes.route(req,send);
  }
  if (req.url.startsWith('/capture/')) {
    if (req.headers.origin !== origin) return reject();
    return encode(req,res);
  }
  if (req.method !== 'GET') return reject();
  try {
    let route = req.url.split('?')[0].slice(1);
    if (route==='projects') {
      // The Mac launcher must not reopen a read-only Docker preview.
      if (process.platform==='darwin') res.setHeader('X-Photography','mac');
      return send(200,'text/html; charset=utf-8',home);
    }
    if (!route) {
      const {scenes:available}=await scenes.list();
      if (!available.length) return send(200,'text/html; charset=utf-8',home);
      route=available.find(s=>s.id==='High')?.id??available[0].id;
    }
    if (originals.includes(route)) {
      const file = await readFile(join(root,'results',route,'scene.html'),'utf8');
      return send(200,'text/html; charset=utf-8',companion(file,route));
    }
    if (assets.has(route)) return send(200,route.endsWith('.css')?'text/css':'text/javascript',await readFile(join(import.meta.dirname,route)));
    if (route === 'favicon.ico') return send(204,'image/x-icon');
    const file=await scenes.viewer(route);
    if (file) return send(200,'text/html; charset=utf-8',companion(file,route));
    send(404,'text/html; charset=utf-8','Scene or file unavailable. <a href="/">Open Photography</a>');
  } catch (error) {
    if (error.code==='ENOENT') return send(404,'text/html; charset=utf-8','Scene or file unavailable. <a href="/">Open Photography</a>');
    console.error(error);
    send(500,'text/plain','Unable to open the local scene or viewer module. Check the terminal.');
  }
});

// Double-clicking again should reuse the current viewer. If a preview or
// another application owns the default port, leave it alone.
const preferred=Number(process.env.PHOTO_PORT || 8787);
for (const port of openProjects ? [preferred,preferred+1] : [preferred]) {
  address='127.0.0.1:'+port;
  origin='http://'+address;
  server.listen(port,'127.0.0.1');
  try {
    await once(server,'listening');
    console.log('Photography available at ' + origin);
    break;
  } catch (e) {
    if (!openProjects || e.code!=='EADDRINUSE') throw e;
    const res=await fetch(origin+'/projects',{redirect:'error',signal:AbortSignal.timeout(1500)}).catch(()=>null);
    await res?.body?.cancel();
    if (res?.ok && res.headers.get('X-Photography')==='mac') break;
    if (port!==preferred) throw Error('Both Photography ports are in use. Close the other viewer and try again.');
  }
}
if (openProjects) {
  if (server.listening) console.log('Leave this window open while you use Photography. Press Control-C to stop.');
  const url=origin+'/projects';
  execFile('open',['-a','Google Chrome',url],error=>{
    if (error) execFile('open',[url],err=>{if(err) console.error('Open '+url+' in your browser.');});
  });
}

for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{
  server.close();
  scenes.stop();
});
