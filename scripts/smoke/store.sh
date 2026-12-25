#!/usr/bin/env bash
# Store screenshots (1080x1920): two clay films (frames drawn by clay_frames.py and added the
# way captured frames are), the camera with onion skin, the timeline, exporting, the films.
# The emulator's camera shows a test pattern, so the viewfinder shows the next clay frame.
PKG=com.anuragstpl.stopframe
source "$(dirname "$0")/${SMOKE_HEAD:-head.sh}"
source "$(dirname "$0")/${STORE_HEAD:-store-head.sh}"
pip install -q cairocffi numpy pillow >/dev/null 2>&1
python3 "$HERE/clay_frames.py" "$HERE/clay/snail" 12 snail && python3 "$HERE/clay_frames.py" "$HERE/clay/bloom" 8 bloom
store_setup
W='const w=ms=>new Promise(r=>setTimeout(r,ms));'
adb shell run-as "$PKG" mkdir -p cache/store
CACHE="/data/user/0/$PKG/cache/store"
echo "frames go to $CACHE"
for scene in snail bloom; do
  for f in "$HERE"/clay/$scene/*.jpg; do
    n="$scene-$(basename "$f")"
    adb exec-in run-as "$PKG" sh -c "cat > '$CACHE/$n'" < "$f" || { adb push "$f" "/data/local/tmp/$n" >/dev/null; adb shell run-as "$PKG" cp "/data/local/tmp/$n" "$CACHE/$n"; }
  done
done
SRC="const src=n=>window.__TAURI_INTERNALS__.convertFileSrc('$CACHE/'+n);"
NEW="const newFilm=async(name)=>{(document.getElementById('btn-new-2').offsetParent ? document.getElementById('btn-new-2') : document.getElementById('btn-new')).click(); await w(700); document.getElementById('nf-name').value=name; document.getElementById('nf-go').click(); await w(5000);};"
js "(async()=>{$W $SRC $NEW await newFilm('Flower power'); for(let i=1;i<=8;i++){await __sf.importFrame(src('bloom-frame-0'+i+'.jpg')); await w(300);} history.back(); await w(1500); return document.getElementById('film-grid').innerText.replace(/\n/g,' | ')})()"
js "(async()=>{$W $SRC $NEW await newFilm('Snail’s big day'); for(let i=1;i<=8;i++){await __sf.importFrame(src('snail-frame-'+String(i).padStart(2,'0')+'.jpg')); await w(300);} __sf.fakeLive(src('snail-frame-09.jpg')); await w(1500); return document.getElementById('cap-count')?.innerText || 'capture'})()"
sshot 1-capture 1
js "(async()=>{$W $SRC for(let i=9;i<=12;i++){await __sf.importFrame(src('snail-frame-'+String(i).padStart(2,'0')+'.jpg')); await w(300);} __sf.openTimeline(); await w(1200); document.querySelectorAll('[data-fr]')[11].click(); await w(300); document.querySelector('[data-tl=hold]').click(); await w(500); document.querySelector('[data-tl=hold]').click(); await w(900); return document.getElementById('tl-count').innerText})()"
sshot 2-timeline 1
js "(async()=>{$W history.back(); await w(1200); document.getElementById('btn-play').click(); await w(1300); return 'playing'})()"
sshot 3-playing 0
js "(async()=>{$W document.getElementById('player').click(); await w(600); __sf.openTimeline(); await w(1000); document.getElementById('tl-export').click(); await w(1000); return document.getElementById('sheet').innerText.replace(/\n/g,' | ').slice(0,200)})()"
sshot 4-export 1
js "(async()=>{$W history.back(); await w(800); const r=await __sf.exportAs('mp4'); return r.replace(/\n/g,' | ')})()"
sshot 5-saved 1
js "(async()=>{$W document.getElementById('done-ok').click(); await w(500); history.back(); await w(900); history.back(); await w(1500); return document.getElementById('film-grid').innerText.replace(/\n/g,' | ')})()"
sshot 6-films 1
finish
