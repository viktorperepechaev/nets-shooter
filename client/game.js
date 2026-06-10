const canvas = document.getElementById("arena");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");

let myId = null;
let arenaW = 900, arenaH = 600;
let maxHp = 100;

const SNAPSHOT_BUFFER_MS = 1000;
const SNAPSHOT_INTERVAL_MS = 16;
const INTERP_DELAY_MS = 100;
const SHOT_RADIUS = 6;
let snapshots = [];
let expectedSnapTime = 0;

const SPEED = 240;
const RADIUS = 18;
const MAX_INPUT_DT = 0.1;

let inputSeq = 0;
let pending = [];
let predicted = null;
let renderError = { x: 0, y: 0 };
let lastInputT = performance.now();

const RECONCILE_TAU = 0.08;
const RECONCILE_SNAP = 120;

const SHOT_SPEED = 480;
const SHOT_TTL = 2.0;
const SHOT_COOLDOWN = 0.25;

let nextCid = 0;
let localShots = [];
let lastShotT = -Infinity;

function applyInput(pos, mask, dt) {
  const vx = ((mask & 8) ? 1 : 0) - ((mask & 2) ? 1 : 0);
  const vy = ((mask & 4) ? 1 : 0) - ((mask & 1) ? 1 : 0);
  pos.x += vx * SPEED * dt;
  pos.y += vy * SPEED * dt;
  pos.x = Math.max(RADIUS, Math.min(arenaW - RADIUS, pos.x));
  pos.y = Math.max(RADIUS, Math.min(arenaH - RADIUS, pos.y));
}

let ws = null;
let playerName = "";

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.onopen  = () => {
    statusEl.textContent = "подключено"; statusEl.classList.add("on");
    ws.send("n " + playerName);
  };
  ws.onclose = () => { statusEl.textContent = "соединение закрыто"; statusEl.classList.remove("on"); };
  ws.onerror = () => { statusEl.textContent = "ошибка соединения"; };
  ws.onmessage = onMessage;
}

function onMessage(ev) {
  const msg = JSON.parse(ev.data);
  if (msg.type === "welcome") {
    myId = msg.you;
    arenaW = msg.w; arenaH = msg.h;
    maxHp = msg.maxHp || maxHp;
    canvas.width = arenaW; canvas.height = arenaH;
  } else if (msg.players) {
    const now = performance.now();

    if (expectedSnapTime < now - 200 || expectedSnapTime > now + 200) {
      expectedSnapTime = now;
    } else {
      expectedSnapTime += SNAPSHOT_INTERVAL_MS;
    }
    snapshots.push({ t: expectedSnapTime, players: msg.players, shots: msg.shots || [] });
    while (snapshots.length > 1 && now - snapshots[0].t > SNAPSHOT_BUFFER_MS) {
      snapshots.shift();
    }

    const meSnap = msg.players.find((p) => p.id === myId);
    if (meSnap) {
      if (!predicted) {
        predicted = { x: meSnap.x, y: meSnap.y };
        renderError.x = 0; renderError.y = 0;
      } else {
        const prevX = predicted.x, prevY = predicted.y;
        predicted.x = meSnap.x;
        predicted.y = meSnap.y;
        pending = pending.filter((c) => c.seq > (meSnap.seq || 0));
        for (const c of pending) applyInput(predicted, c.mask, c.dt);
        renderError.x += prevX - predicted.x;
        renderError.y += prevY - predicted.y;
        if (Math.hypot(renderError.x, renderError.y) > RECONCILE_SNAP) {
          renderError.x = 0; renderError.y = 0;
        }
      }
    }
  }
}

function findById(list, id) {
  return list.find((e) => e.id === id) || null;
}

function interpolateEntities(key, renderTime) {
  if (snapshots.length === 0) return [];
  if (snapshots.length === 1) return snapshots[0][key];

  const oldest = snapshots[0];
  const newest = snapshots[snapshots.length - 1];

  if (renderTime <= oldest.t) return oldest[key];
  if (renderTime >= newest.t) return newest[key];

  let s0 = oldest, s1 = newest;
  for (let i = 0; i < snapshots.length - 1; i++) {
    if (snapshots[i].t <= renderTime && renderTime <= snapshots[i + 1].t) {
      s0 = snapshots[i];
      s1 = snapshots[i + 1];
      break;
    }
  }

  const span = s1.t - s0.t;
  const alpha = span > 0 ? (renderTime - s0.t) / span : 1;

  return s1[key].map((e1) => {
    const e0 = findById(s0[key], e1.id);
    if (!e0) return e1;
    return {
      ...e1,
      x: e0.x + (e1.x - e0.x) * alpha,
      y: e0.y + (e1.y - e0.y) * alpha,
    };
  });
}

const KEY = { w: 1, a: 2, s: 4, d: 8 };
let mask = 0;

function setKey(k, down) {
  const bit = KEY[k];
  if (!bit) return;
  mask = down ? (mask | bit) : (mask & ~bit);
}

addEventListener("keydown", (e) => {
  if (e.target && e.target.tagName === "INPUT") return;
  const k = e.key.toLowerCase();
  if (KEY[k]) { setKey(k, true); e.preventDefault(); }
});
addEventListener("keyup", (e) => {
  if (e.target && e.target.tagName === "INPUT") return;
  const k = e.key.toLowerCase();
  if (KEY[k]) { setKey(k, false); e.preventDefault(); }
});
addEventListener("blur", () => {
  mask = 0;
});

canvas.addEventListener("mousedown", (e) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const r = canvas.getBoundingClientRect();
  const tx = (e.clientX - r.left) * (canvas.width  / r.width);
  const ty = (e.clientY - r.top)  * (canvas.height / r.height);

  if (!predicted) { ws.send(`s ${tx.toFixed(1)} ${ty.toFixed(1)}`); return; }

  const now = performance.now();
  if ((now - lastShotT) < SHOT_COOLDOWN * 1000) return;

  const mx = predicted.x, my = predicted.y;
  let dx = tx - mx, dy = ty - my;
  const len = Math.hypot(dx, dy);
  if (len === 0) return;
  dx /= len; dy /= len;

  lastShotT = now;
  const cid = ++nextCid;
  localShots.push({
    cid, x0: mx, y0: my,
    vx: dx * SHOT_SPEED, vy: dy * SHOT_SPEED,
    born: now, seen: false,
  });
  ws.send(`s ${tx.toFixed(1)} ${ty.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)} ${cid}`);
});

function sampleInput() {
  const now = performance.now();
  let dt = (now - lastInputT) / 1000;
  lastInputT = now;
  if (dt > MAX_INPUT_DT) dt = MAX_INPUT_DT;

  if (!predicted || mask === 0 || dt <= 0) return;

  const dtMs = Math.round(dt * 1000 * 10) / 10;
  const dtq = dtMs / 1000;
  inputSeq += 1;
  applyInput(predicted, mask, dtq);
  pending.push({ seq: inputSeq, mask, dt: dtq });
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(`i ${inputSeq} ${mask} ${dtMs.toFixed(1)}`);
  }
}

let lastFrameT = performance.now();
function decayRenderError() {
  const now = performance.now();
  const dt = (now - lastFrameT) / 1000;
  lastFrameT = now;
  const k = Math.exp(-dt / RECONCILE_TAU);
  renderError.x *= k;
  renderError.y *= k;
  if (Math.abs(renderError.x) < 0.05) renderError.x = 0;
  if (Math.abs(renderError.y) < 0.05) renderError.y = 0;
}

function draw() {
  sampleInput();
  decayRenderError();

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= arenaW; x += 40) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, arenaH); ctx.stroke();
  }
  for (let y = 0; y <= arenaH; y += 40) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(arenaW, y); ctx.stroke();
  }

  const now = performance.now();
  const renderTime = now - INTERP_DELAY_MS;
  const players = interpolateEntities("players", renderTime);
  const shots = interpolateEntities("shots", renderTime);

  const serverMyCids = new Set();
  if (snapshots.length) {
    for (const sh of snapshots[snapshots.length - 1].shots) {
      if (sh.owner === myId && sh.cid) serverMyCids.add(sh.cid);
    }
  }
  localShots = localShots.filter((s) => {
    if (serverMyCids.has(s.cid)) s.seen = true;
    const age = (now - s.born) / 1000;
    const px = s.x0 + s.vx * age, py = s.y0 + s.vy * age;
    if (px < 0 || px > arenaW || py < 0 || py > arenaH) return false;
    if (s.seen && !serverMyCids.has(s.cid)) return false;
    if (age > SHOT_TTL + 0.25) return false;
    if (!s.seen && age > 1.0) return false;
    return true;
  });

  function drawShot(x, y) {
    ctx.beginPath();
    ctx.arc(x, y, SHOT_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = "#e8d8a0";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#a98b3a";
    ctx.stroke();
  }

  for (const sh of shots) {
    if (sh.owner === myId) continue;
    drawShot(sh.x, sh.y);
  }

  for (const s of localShots) {
    const age = (now - s.born) / 1000;
    drawShot(s.x0 + s.vx * age, s.y0 + s.vy * age);
  }

  for (const p of players) {
    const me = p.id === myId;

    const px = (me && predicted) ? predicted.x + renderError.x : p.x;
    const py = (me && predicted) ? predicted.y + renderError.y : p.y;

    const barW = 36, barH = 4;
    const barX = px - barW / 2, barY = py - 18 - 12;
    const frac = Math.max(0, Math.min(1, p.hp / maxHp));
    ctx.fillStyle = "rgba(120,40,40,0.9)";
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = "#5fcf6a";
    ctx.fillRect(barX, barY, barW * frac, barH);

    ctx.beginPath();
    ctx.arc(px, py, 18, 0, Math.PI * 2);
    ctx.fillStyle = me ? "#46c39a" : "#d8853a";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = me ? "#2f8f6f" : "#9c5b20";
    ctx.stroke();

    ctx.fillStyle = "rgba(231,230,223,0.9)";
    ctx.font = "12px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    const label = p.name ? p.name : ("#" + p.id);
    ctx.fillText(label + (me ? " (вы)" : ""), px, barY - 4);
  }

  requestAnimationFrame(draw);
}

const gate = document.getElementById("nameGate");
const nameInput = document.getElementById("nameInput");
const playBtn = document.getElementById("playBtn");

function submitName() {
  playerName = nameInput.value.trim().slice(0, 16) || "Гость";
  gate.style.display = "none";
  connect();
}
playBtn.addEventListener("click", submitName);
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitName();
});
nameInput.focus();

draw();
