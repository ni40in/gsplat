// Force the same arc on rendered frames, independent of input easing or display refresh.
export async function orbit(n = 100) {
  const app = window.app, device = app.graphicsDevice, gl = device.gl;
  const camera = app.root.findComponent('camera').entity;
  const start = camera.getPosition().clone(), rotation = camera.getEulerAngles().clone();
  const pivot = camera.forward.clone().mulScalar(4.101224071595627).add(start);
  const x = start.x - pivot.x, z = start.z - pivot.z, ext = gl.getExtension('WEBGL_debug_renderer_info');
  const times = [];
  let i = -20, last;
  await new Promise(resolve => {
    function move() {
      const a = 0.075 * Math.sin(i * 2 * Math.PI / n);
      camera.setPosition(pivot.x+x*Math.cos(a)+z*Math.sin(a), start.y, pivot.z+z*Math.cos(a)-x*Math.sin(a));
      camera.setEulerAngles(rotation.x,rotation.y+a*180/Math.PI,rotation.z);
      app.renderNextFrame = true;
    }
    function finish() {
      const now = performance.now();
      if (i >= 0) times.push(now-last);
      last = now;
      if (++i === n) {
        app.off('update',move);
        app.off('frameend',finish);
        app.renderNextFrame = true;
        resolve();
      }
    }
    app.on('update',move);
    app.on('frameend',finish);
  });
  times.sort((a,b) => a-b);
  return {renderer:device.deviceType,gpu:ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
    width:device.width,height:device.height, frames:n, medianMs:times[Math.ceil(n*.5)-1],
    p95Ms:times[Math.ceil(n*.95)-1], avgMs:times.reduce((a,b)=>a+b)/n};
}
