# Motion bundle — how to rebuild

`assets/motion-lib.js` is a tree-shaken, minified bundle of the pinned libraries
installed at `~/workspace/tools/motion-14-repos-2026-12-17/` (animejs 5.1.0,
motion 15.0.3 mini entry, ola 1.2.2 — all MIT, $0; Motion+ paid tier never used).
Our own motion code is `assets/motion.js` (plain script, no build needed).

Rebuild (only after a fresh version/script check of any new pin):

```sh
cp frontend/motion-src/entry.js ~/workspace/tools/motion-14-repos-2026-12-17/netmonitor-entry.js
cd ~/workspace/tools/motion-14-repos-2026-12-17
~/workspace/tools/video-stack/node_modules/.bin/esbuild netmonitor-entry.js \
  --bundle --minify --format=iife --target=es2019 \
  --banner:js="/* FS AI NetMonitor motion bundle: animejs 5.1.0 + motion 15.0.3 (mini) + ola 1.2.2 — all MIT. Source: frontend/motion-src/entry.js */" \
  --outfile=~/workspace/fs-ai-netmonitor-phase5/frontend/assets/motion-lib.js
```

Deploy note: the Pages deploy uploads `index.html` + every file in
`frontend/assets/`, so both new files ship automatically on the next approved
deploy. No CSP change needed (`script-src 'self'` already covers them).
