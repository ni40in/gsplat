// The library and import workflow also work without a model or WebGL context.
export const home=`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Projects · Photography</title>
  <link rel="stylesheet" href="/panel.css">
  <style>
    body {margin:0; display:grid; min-height:100dvh; place-items:center}
    #photo {position:static; width:min(392px,100vw - 32px); padding:24px}
    h1 {font-size:22px; letter-spacing:-.02em; margin:0}
    p {color:var(--sub); margin:7px 0 20px; line-height:1.55}
    #photo #projects {padding:9px 12px}
    #photo #projects span {margin-left:auto}
    #photo #new-scene {width:100%; min-height:38px; color:var(--well); background:var(--key); font-weight:600; font-size:13px}
    #photo #scene {width:100%; margin-bottom:8px}
    #photo #scene:disabled {display:none}
    #notice {color:#ffb5a7; margin:12px 0 0}
    #notice:empty {display:none}
  </style>
</head>
<body>
  <main id="photo">
    <h1>Photography</h1>
    <p>Open Projects to organize your shoots, or create a scene from a capture folder.</p>
    <button id="projects" aria-label="Browse projects" aria-haspopup="dialog" disabled>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
        <path d="M3 19V5a1 1 0 011-1h5l2 3h9a1 1 0 011 1v11a1 1 0 01-1 1H4a1 1 0 01-1-1Z"/>
      </svg>
      <strong id="current-project">Projects</strong><small id="scene-count"></small><span aria-hidden="true">›</span>
    </button>
    <select id="scene" disabled aria-label="Saved scenes"></select>
    <button id="scene-folder" hidden>Show in Finder</button>
    <button id="new-scene" aria-haspopup="dialog" disabled><span aria-hidden="true">+</span> New scene</button>
    <button id="scene-activity" aria-haspopup="dialog" hidden></button>
    <p id="notice" role="alert"></p>
  </main>
  <script type="module">
    import {sceneLibrary} from '/new-scene.mjs';
    const library=sceneLibrary({scene:null},{},message=>document.getElementById('notice').textContent=message);
    if (location.pathname==='/projects') {
      await library.initialized;
      document.getElementById('projects').click();
    }
  </script>
</body>
</html>`;
