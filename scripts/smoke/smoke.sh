#!/usr/bin/env bash
# Smoke test on an emulator (with its emulated camera): new film, six frames with onion
# skin, preview, timeline edits, then MP4, GIF and frame-archive exports.
PKG=com.anuragstpl.stopframe
source "$(dirname "$0")/${SMOKE_HEAD:-head.sh}"
shot 01-films-empty
connect
W='const w=ms=>new Promise(r=>setTimeout(r,ms));'
js "JSON.stringify({banner: getComputedStyle(document.documentElement).getPropertyValue('--banner'), top: getComputedStyle(document.documentElement).getPropertyValue('--top'), mp4: __sf.mp4()})"
js "(async()=>{$W document.getElementById('btn-new-2').click(); await w(600); document.getElementById('nf-name').value='Rocket Cat'; document.getElementById('nf-go').click(); await w(6000); const v=document.getElementById('video'); return JSON.stringify({video:[v.videoWidth,v.videoHeight], msg: document.getElementById('cam-msg').hidden ? '' : document.getElementById('cam-msg-text').innerText, vf: document.getElementById('vf').style.width + 'x' + document.getElementById('vf').style.height})})()"
shot 02-capture
js "(async()=>{$W for(let i=0;i<3;i++){await __sf.capture(); await w(900);} const f=__sf.film(); return f.frames.length + ' frames, lock=' + !document.getElementById('chip-lock').hidden})()"
shot 03-onion
js "(async()=>{$W for(let i=0;i<3;i++){await __sf.capture(); await w(900);} return document.getElementById('cap-count').innerText})()"
js "(async()=>{$W document.getElementById('btn-play').click(); await w(700); return 'playing ' + !document.getElementById('player').hidden})()"
shot 04-playing
js "(async()=>{$W document.getElementById('player').click(); await w(300); document.getElementById('btn-undo').click(); await w(1200); return document.getElementById('cap-count').innerText})()"
js "(async()=>{$W __sf.openTimeline(); await w(800); document.querySelectorAll('[data-fr]')[1].click(); await w(300); document.querySelector('[data-tl=hold]').click(); await w(1000); document.querySelector('[data-tl=right]').click(); await w(1000); return document.getElementById('tl-count').innerText + ' | ' + document.getElementById('tl-grid').innerText.replace(/\n/g,' ')})()"
shot 05-timeline
js "(async()=>{$W const t=Date.now(); const r=await __sf.exportAs('mp4'); return (Date.now()-t)+'ms | ' + r.replace(/\n/g,' | ')})()"
shot 06-mp4-saved
adb shell content query --uri content://media/external/video/media --projection _display_name:relative_path:_size:duration:width:height > "$OUT/videos.txt" 2>&1; cat "$OUT/videos.txt"
V=$(adb shell 'ls /sdcard/Movies/Stopframe/ 2>/dev/null' | tr -d '\r' | head -1); [ -n "$V" ] && adb pull "/sdcard/Movies/Stopframe/$V" "$OUT/film.mp4"
js "(async()=>{$W document.getElementById('done-ok').click(); await w(400); const r=await __sf.exportAs('gif'); return r.replace(/\n/g,' | ')})()"
shot 07-gif-saved
adb shell content query --uri content://media/external/images/media --projection _display_name:relative_path:_size:mime_type > "$OUT/images.txt" 2>&1; cat "$OUT/images.txt"
G=$(adb shell 'ls /sdcard/Pictures/Stopframe/ 2>/dev/null' | tr -d '\r' | head -1); [ -n "$G" ] && adb pull "/sdcard/Pictures/Stopframe/$G" "$OUT/film.gif"
js "(async()=>{$W document.getElementById('done-ok').click(); await w(400); __sf.exportAs('zip'); await w(3000); return 'zip shared'})()"
shot 08-zip-share
adb shell input keyevent KEYCODE_BACK; sleep 2
js "(async()=>{$W history.back(); await w(800); history.back(); await w(1500); return document.getElementById('film-grid').innerText.replace(/\n/g,' | ')})()"
shot 09-films
finish
ls -la "$OUT"/film.* 2>/dev/null
