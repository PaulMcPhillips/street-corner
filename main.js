// main.js - loads the game, runs one frame after the other, and sends it the keys, the mouse and the fingers.
import createGame from './game.js?v=ebbc20de9b';

const $ = id => document.getElementById(id);
const canvas = $('game'), start = $('start'), play = $('play'), label = $('label');
const options = new URLSearchParams(location.search);      // only for tests: ?test&start=x,z,yaw&luck=1,1,1&seed=5
const JOB_PERSON = 3;                                      // see blob.h

const NO_WEBGL = 'This browser cannot show the game. It needs WebGL 2. Please try a new version of Chrome, Edge, Firefox or Safari.';

let game;                 // the WebAssembly program. Its functions have a "_" in front of their names
let playing = false;      // false while the start page is open
let failed = false;

// The game writes its log here. Errors also show on the page, so that a player can tell us what happened.
const problems = [];
let card = '';                                             // name of the graphics card
function log(line) {
  console.log(line);
  if (line.startsWith('ERROR')) problems.push(line.slice(7));
}
function fail(text) {
  if (failed) return;
  failed = true;
  start.hidden = false;
  play.hidden = true;
  $('error').textContent = text;
  if (problems.length) $('details').textContent = [...problems.slice(0, 4), card].join('\n').slice(0, 900);
}
function progress(share) {                                 // 0..1
  $('bar').style.transform = `scaleX(${share})`;
  play.setAttribute('aria-label', `Loading, ${Math.round(share * 100)} %`);
}
// Copies bytes into the memory of the game, calls a function with their address, and frees them again.
function withBytes(buffer, use) {
  const at = game._malloc(buffer.byteLength);
  game.HEAPU8.set(new Uint8Array(buffer), at);
  use(at);
  game._free(at);
}

// ------------------------------------------------------------------ workers: they build the town (see worker.js)
const workers = Array.from({ length: Math.min(Math.max((navigator.hardwareConcurrency || 4) >> 1, 2), 6) },
  () => new Worker('worker.js?v=ebbc20de9b'));
for (const w of workers) w.onerror = () => fail('A part of the game could not start. Please reload the page.');

// Makes the ten models of the people. Each worker takes the next number when it is free.
function makePeople() {
  return new Promise(resolve => {
    const PEOPLE = game._webPeople();
    let next = 0, done = 0;
    const give = w => { if (next < PEOPLE) w.postMessage([JOB_PERSON, next++, 0, 0]); };
    for (const w of workers) {
      w.onmessage = ({ data }) => {
        if (data.error) return fail('A part of the game could not load. Please reload the page.');
        withBytes(data.bytes, at => game._webPerson(data.job[1], at));
        done++;
        give(w);
        if (done === PEOPLE) resolve();
      };
      give(w);
    }
  });
}

// ------------------------------------------------------------------ sound (see audio.js)
let sound = null;         // { context, node }
// The soft limit of the phone (MusicPlayer::mix): below 0.75 nothing changes. Above it, the curve becomes flat and never reaches 1.
// A WaveShaper reads its curve only from -1 to 1. So the sound first becomes 4 times quieter, and the curve is made for -4 to 4.
function limiter(context) {
  const SIZE = 16385, curve = new Float32Array(SIZE);
  for (let i = 0; i < SIZE; i++) {
    const x = (i / (SIZE - 1) * 2 - 1) * 4, a = Math.abs(x);
    curve[i] = a > 0.75 ? Math.sign(x) * (0.75 + 0.25 * (1 - 1 / (1 + (a - 0.75) * 4))) : x;
  }
  const into = new GainNode(context, { gain: 0.25 }), shape = new WaveShaperNode(context, { curve });
  into.connect(shape).connect(context.destination);
  return { into, out: shape };
}
async function startSound() {
  try {
    const context = new AudioContext({ latencyHint: 'interactive' });   // a browser allows sound only after a click or a key
    context.resume();
    sound = { context, node: null };
    const all = limiter(context);
    startMusic(context, all.into);                                    // before the first "await": a phone allows it only inside the click
    const [wasm] = await Promise.all([
      fetch('audio.wasm?v=ebbc20de9b').then(r => r.arrayBuffer()),
      context.audioWorklet.addModule('audio.js?v=ebbc20de9b')]);
    const node = new AudioWorkletNode(context, 'street-sound', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { wasm, test: options.has('test') } });
    node.connect(all.into);
    sound.node = node;
    if (options.has('test')) {                             // the test reads the loudness here
      node.port.onmessage = ({ data }) => window.fightSounds = data;     // [recordings, how often the game asked for one]
      const meter = window.meter = new AnalyserNode(context, { fftSize: 2048 });
      node.connect(meter);
      const other = window.musicMeter = new AnalyserNode(context, { fftSize: 2048 });
      decks.forEach(d => d.gain.connect(other));
      all.out.connect(window.allMeter = new AnalyserNode(context, { fftSize: 2048 }));
    }
  } catch (e) { console.warn('no sound:', e); }            // the game also works without sound
}
function sendSound(bytes) {
  if (sound?.node && sound.context.state === 'running') sound.node.port.postMessage(bytes, [bytes.buffer]);
}

// ------------------------------------------------------------------ music
// Two players, one for each "deck" of the game (see music.h). An <audio> element loads its file while it plays,
// so the music does not make the start slower, and a track that never plays is never loaded.
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
const decks = [];
function startMusic(context, output) {
  for (let i = 0; i < 2; i++) {
    const audio = new Audio(SILENCE), gain = new GainNode(context, { gain: 0 });
    context.createMediaElementSource(audio).connect(gain).connect(output);
    audio.play().catch(() => {});                          // the click now also allows this element to play later
    decks.push({ audio, gain, serial: 0, playing: false });
  }
  game._webMusicStart();                                   // the first track starts now, and not behind the start page
}
function text(at) { let s = ''; while (game.HEAPU8[at]) s += String.fromCharCode(game.HEAPU8[at++]); return s; }
function playMusic() {
  decks.forEach((d, i) => {
    const track = game._webMusicDeck(i, 0), serial = game._webMusicDeck(i, 1);
    if (track < 0) { if (d.playing) { d.audio.pause(); d.playing = false; } return; }
    if (serial !== d.serial) {
      d.serial = serial; d.playing = true;
      d.audio.src = `${text(game._webMusicFile(track))}.m4a?v=50e2173a75`;    // a new source starts at its beginning
      d.audio.play().catch(e => { if (e.name !== 'AbortError') console.warn('no music:', e); });
    }
    d.gain.gain.setTargetAtTime(game._webMusicDeck(i, 2), sound.context.currentTime, 0.02);
  });
  musicButton.setAttribute('aria-pressed', !!game._webMusicOn());
}
function pauseMusic(pause) {
  for (const d of decks) if (d.playing) { if (pause) d.audio.pause(); else d.audio.play().catch(() => {}); }
}
const musicButton = $('music');
musicButton.addEventListener('click', () => { game._webMusicSwitch(); canvas.focus(); });

// ------------------------------------------------------------------ screen
let ratio = 1;            // canvas pixels for one CSS pixel
let wantedSize = true;
function fitScreen() {
  wantedSize = false;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  // Very large screens get fewer pixels: the difference is small, and the work for the graphics card is not.
  ratio = Math.min(devicePixelRatio || 1, Math.sqrt(3.7e6 / (w * h)));
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  // The pixels of a phone are so small that 80 % of them look the same. A PC monitor needs all of them.
  game._webScreen(canvas.width, canvas.height, ratio, $('inset').offsetHeight * ratio, ratio < 1.5 ? 1 : 0.8, 0.35);
}
new ResizeObserver(() => wantedSize = true).observe(canvas);

// ------------------------------------------------------------------ money and pocket: they stay in the storage of this browser
// One line of numbers: the money, the largest health, and the count of each product. Then "car" and its place, if he has one, and "day" with the clock and the debt. A line from before the shop has only the money.
const PURSE = options.has('test') ? 'street-corner-test-money' : 'street-corner-money';
const SETTINGS = options.has('test') ? 'street-corner-test-settings' : 'street-corner-settings';   // "music 1". "New game" keeps it
let saved = '', liked = '', saveTime = 0;
function loadPurse() {
  let text = '';
  try { text = localStorage.getItem(PURSE) ?? ''; } catch {}                      // a private window can refuse this
  if (!/^[0-9. ]{1,100}( car( -?[0-9.]{1,12}){3})?( day( [0-9]{1,9}){5})?$/.test(text)) text = '';
  putLine(text);
  if (text) game._webLoad();
  saved = text;
  try { liked = localStorage.getItem(SETTINGS) ?? ''; } catch {}
  if (/^music [01]$/.test(liked)) { putLine(liked); game._webLoadSettings(); }
}
function putLine(text) {
  const at = game._webLine();
  for (let i = 0; i <= text.length; i++) game.HEAPU8[at + i] = text.charCodeAt(i) || 0;   // the 0 ends the text
}
function savePurse() {
  if (!playing) return;
  try {
    game._webSave();
    let now = text(game._webLine());
    if (now !== saved) localStorage.setItem(PURSE, saved = now);
    game._webSaveSettings();
    now = text(game._webLine());
    if (now !== liked) localStorage.setItem(SETTINGS, liked = now);
  } catch {}
}
addEventListener('pagehide', savePurse);

// ------------------------------------------------------------------ frames
let ready = false, mostWaiting = 0;
function frame(now) {
  if (failed) return;
  requestAnimationFrame(frame);
  if (wantedSize) fitScreen();                             // here, and not in the observer: a new size clears the canvas
  turnWithKeys(now);
  const drawn = game._webFrame(now);
  if (now - saveTime > 250) { saveTime = now; savePurse(); }
  if (decks.length) playMusic();
  if (!ready) {
    const n = game._webWaiting();
    mostWaiting = Math.max(mostWaiting, n);
    progress(0.85 + 0.15 * (1 - n / Math.max(mostWaiting, 1)));
    if (drawn) {
      ready = true;
      performance.mark('ready');
      play.disabled = false;
      label.textContent = 'Play';
      play.removeAttribute('aria-label');
      play.focus({ focusVisible: false });
    }
  }
}

// ------------------------------------------------------------------ keys and mouse
const held = new Set();
const down = (...codes) => codes.some(c => held.has(c));
let turnTime = 0;
function sendKeys() {
  let x = down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft'), y = down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown');
  const size = Math.hypot(x, y) || 1, speed = down('ShiftLeft', 'ShiftRight') ? 0.4 : 1;
  game._webKeys(x / size * speed, y / size * speed);
  game._webBrake(down('Space') ? 1 : 0);
}
function turnWithKeys(now) {
  const dt = Math.min(now - turnTime, 50) / 1000;
  turnTime = now;
  const way = down('KeyE') - down('KeyQ');
  // 120 degrees in one second. The short side of the picture = 150 degrees (see Game::turnCamera).
  if (playing && way) game._webTurn(-way * Math.min(canvas.width, canvas.height) * 0.8 * dt);
}
function useTouch(on) {                                    // the circle and the buttons show only for fingers
  document.body.classList.toggle('touch', on);
  game?._webControls(on && playing ? 1 : 0);
}
const GAME_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyF', 'KeyB', 'KeyM', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Enter', 'NumpadEnter', 'Space', 'ShiftLeft', 'ShiftRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
addEventListener('keydown', e => {
  // "code" is the place of the key, so WASD also works on a keyboard with other letters.
  if (!playing || !GAME_KEYS.includes(e.code) || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();                                      // the space bar must not press a button of the page
  if (e.repeat) return;
  useTouch(false);
  held.add(e.code);
  if (e.code === 'Space') game._webJump();
  if (e.code === 'KeyF') game._webAct();
  if (e.code.endsWith('Enter')) game._webEnter();
  if (e.code === 'KeyM') game._webMusicSwitch();
  if (e.code === 'KeyB') game._webPocket(-1);
  if (e.code.startsWith('Digit')) game._webPocket(e.code.slice(5) - 1);
  sendKeys();
});
addEventListener('keyup', e => { if (held.delete(e.code) && game) sendKeys(); });

const place = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * ratio, (e.clientY - r.top) * ratio]; };
let turning = false;
canvas.addEventListener('mousedown', e => {
  if (!playing) return;
  e.preventDefault();
  canvas.focus();
  useTouch(false);
  if (e.button === 0) game._webClick(...place(e));
  if (e.button === 2) turning = true;
});
addEventListener('mousemove', e => { if (turning && e.buttons & 2) game._webTurn(e.movementX * ratio); else turning = false; });
addEventListener('mouseup', e => { if (e.button === 2) turning = false; });
canvas.addEventListener('contextmenu', e => e.preventDefault());

// ------------------------------------------------------------------ fingers (also a pen)
const DOWN = 0, MOVE = 1, UP = 2, CANCEL = 3;
function finger(type, e) {
  if (e.pointerType === 'mouse' || !playing) return;
  e.preventDefault();                                      // the browser must not make a mouse click from this touch
  if (type === DOWN) { useTouch(true); canvas.setPointerCapture(e.pointerId); }
  game._webTouch(type, e.pointerId, ...place(e));
}
canvas.addEventListener('pointerdown', e => finger(DOWN, e));
canvas.addEventListener('pointermove', e => finger(MOVE, e));
canvas.addEventListener('pointerup', e => finger(UP, e));
canvas.addEventListener('pointercancel', e => finger(UP, e));
// Safari on iPhones makes mouse events and zooms with a double tap, unless the page also stops these events.
for (const t of ['touchstart', 'touchmove', 'touchend']) canvas.addEventListener(t, e => e.preventDefault(), { passive: false });

// ------------------------------------------------------------------ pause
function release() {                                       // nobody holds a key or the circle any more
  held.clear();
  turning = false;
  if (game) { sendKeys(); game._webTouch(CANCEL, 0, 0, 0); }
}
addEventListener('blur', release);
document.addEventListener('visibilitychange', () => {
  release();
  pauseMusic(document.hidden);
  if (document.hidden) sound?.context.suspend();
  else { sound?.context.resume(); game?._webResume(); }
});
// Some phones stop the sound after a call. The next touch starts it again.
addEventListener('pointerup', () => { if (sound && sound.context.state !== 'running') sound.context.resume(); });

const full = $('full');
const canFill = document.documentElement.requestFullscreen && document.fullscreenEnabled;
full.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {});
  canvas.focus();
});

play.addEventListener('click', () => {
  start.hidden = true;
  full.hidden = !canFill;
  musicButton.hidden = false;
  playing = true;
  game._webPlay();
  try { sessionStorage.removeItem('street-corner-retry'); } catch {}
  useTouch(document.body.classList.contains('touch'));    // show the circle now, if this is a touch screen
  canvas.focus();
  if (!sound) startSound();
  if (!options.has('test') || options.has('menu')) game._webOpenMenu();   // "Continue" or "New game", if he has money or things
});

// ------------------------------------------------------------------ start
useTouch(matchMedia('(pointer: coarse)').matches);
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  // Some browsers start their graphics again a moment after the page opens. Then one new try of the page is enough.
  try {
    if (!playing && !failed && !sessionStorage.getItem('street-corner-retry')) {
      sessionStorage.setItem('street-corner-retry', '1');
      failed = true;                                       // no message for this try
      location.reload();
      return;
    }
  } catch {}                                               // no storage: show the message
  problems.push(e.statusMessage || 'graphics lost'), fail('The graphics card stopped the game. Please reload the page.');
});

(async () => {
  progress(0.03);
  game = await createGame({
    locateFile: name => `${name}?v=ebbc20de9b`,
    workerCount: workers.length,
    sendJob: (w, job) => workers[w].postMessage(job),
    sendSound,
    print: log, printErr: log,
  });
  if (!game._webBegin()) return fail(NO_WEBGL);
  const gl = canvas.getContext('webgl2'), info = gl.getExtension('WEBGL_debug_renderer_info');
  card = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
  performance.mark('people and shaders');
  // The workers make the people while the graphics driver compiles the shaders. The first visit takes the longest:
  // after that, the browser remembers the shaders.
  let people = 0;
  makePeople().then(() => people = 1);
  for (let shaders = 0; shaders < 1 || !people; await new Promise(r => setTimeout(r, 60))) {
    shaders = game._webShaders();
    progress(0.1 + 0.6 * shaders + 0.1 * people);
  }
  performance.mark('textures');
  workers.forEach((w, i) => w.onmessage = ({ data }) => withBytes(data.bytes, at => game._webJobDone(i, at)));
  label.textContent = 'Preparing the street';
  await new Promise(r => requestAnimationFrame(() => setTimeout(r)));        // show the text before the long work

  const [x, z, yaw] = (options.get('start') ?? '0.9,0.4,0.35').split(',').map(Number);
  const seed = Number(options.get('seed')) || Math.floor(Math.random() * 2 ** 31);
  if (options.has('test')) game._webDay(Number(options.get('day') ?? 0));     // in a test, normally no evening comes
  loadPurse();
  if (options.has('test') && options.has('work')) game._webWork(...[0, 1, 2, 3, 4, 5, 6, 7].map(i => Number(options.get('work').split(',')[i] ?? (i === 7 ? -1 : 0))));
  if (!game._webInit(seed, x, z, yaw)) {
    problems.push('the browser stopped the graphics during the start');
    return fail('The graphics card stopped the game during the start. Please close other tabs and reload the page.');
  }
  if (problems.some(p => p.startsWith('link'))) return fail('The graphics card cannot run a part of this game. Please send us this text:');
  performance.mark('town');
  progress(0.85);
  if (options.has('turn')) game._webLook(Number(options.get('turn')));
  if (options.has('luck')) game._webLuck(...options.get('luck').split(',').map(Number));
  if (options.has('test')) window.game = game;
  useTouch(document.body.classList.contains('touch'));
  fitScreen();
  requestAnimationFrame(frame);
})().catch(e => { console.error(e); fail('The game could not load. Please reload the page, or try a new version of your browser.'); });
