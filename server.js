const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const https = require('https');
const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = process.env.DATA_DIR || __dirname;
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
}
const DATA_FILE = path.join(DATA_DIR, 'data.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const VOTE_QUOTA = 100;
const VOTE_WINDOW_MS = 24 * 60 * 60 * 1000;
const VOTE_FILE = path.join(DATA_DIR, 'vote_quota.json');

// IP -> { used: 已用点数, since: 本轮窗口开始时间戳 }
let ipVotes = {};
try {
  if (fs.existsSync(VOTE_FILE)) ipVotes = JSON.parse(fs.readFileSync(VOTE_FILE, 'utf8')) || {};
} catch (e) { ipVotes = {}; }

function saveVotes() {
  try { fs.writeFileSync(VOTE_FILE, JSON.stringify(ipVotes)); } catch (e) {}
}

// 取某 IP 当前窗口额度，窗口过期则自动重置
function getQuota(ip) {
  const rec = ipVotes[ip];
  if (!rec) return { used: 0, remaining: VOTE_QUOTA, resetAt: null };
  if (Date.now() - rec.since >= VOTE_WINDOW_MS) {
    delete ipVotes[ip];
    saveVotes();
    return { used: 0, remaining: VOTE_QUOTA, resetAt: null };
  }
  return {
    used: rec.used,
    remaining: Math.max(0, VOTE_QUOTA - rec.used),
    resetAt: rec.since + VOTE_WINDOW_MS
  };
}

function clientIpOf(req) {
  let ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  if (String(ip).includes(',')) ip = String(ip).split(',')[0].trim();
  return String(ip);
}

function getAssetFiles(dir) {
  const fullPath = path.join(__dirname, 'public', dir);
  try {
    if (!fs.existsSync(fullPath)) return [];
    return fs.readdirSync(fullPath)
      .filter(f => /\.(png|jpg|jpeg|gif|webp)$/i.test(f))
      .sort();
  } catch (e) { return []; }
}

const MAX_PLAYERS = 16;
const DISPLAY_MODES = ['hero-wall', 'scoreboard', 'hero-wall-board', 'hidden'];
const DEFAULT_THRESHOLD = 12.5;

// 天选之人（排位）：单/三排常用段位
const RANK_QV = ['无间修罗', '无双修罗', '无相龙王', '无量梵天'];
// 天人之战：按分数区间自动判定
const RANK_TIANREN = [
  { name: '凡尘武师', min: 3000 },
  { name: '绝顶高手', min: 3500 },
  { name: '云霄武圣', min: 4000 },
  { name: '星月宗师', min: 4500 },
  { name: '日曜名宿', min: 5000 },
  { name: '穹苍魁首', min: 5500 },
  { name: '御天尊者', min: 6000 },
  { name: '劫虚圣主', min: 6500 },
  { name: '无间泰斗', min: 7000 }
];

function tianrenRankOf(score) {
  const s = Number(score);
  if (!isFinite(s) || s <= 0) return '';
  let cur = '';
  RANK_TIANREN.forEach(t => { if (s >= t.min) cur = t.name; });
  return cur;
}

function defaultProfile() {
  return {
    gameId: '', modes: '', bestRank: '', tianrenScore: '',
    hero: '', damage: '', honors: ''
  };
}

function defaultPlayer(i) {
  return {
    id: `选手${i}`, avatar: '', tier: '', damage: '',
    profile: defaultProfile(),
    heroes: new Array(5).fill(''),
    kills: new Array(5).fill(0),
    ranks: new Array(5).fill(null),
    dead: new Array(5).fill(false),
    wudaoScore: 0,
    votes: 0
  };
}

function defaultData() {
  const players = [];
  for (let i = 1; i <= 8; i++) players.push(defaultPlayer(i));
  return {
    players,
    currentGame: 0,
    threshold: DEFAULT_THRESHOLD,
    maxGames: 5,
    heroLimit: 1,
    visible: true,
    scoreboardCollapsed: false,
    champion: null,
    cardPlayerId: null,
    displayMode: 'hero-wall',
    liveBoardVisible: true,
    cardVisible: true,
    highlightVisible: false,
    summaryGame: 'auto',
    parade: { visible: false, playerId: null, auto: false },
    wudaoEnabled: false,
    showWudaoCol: false,
    wudaoMatchVisible: false,
    wudaoPlayerA: '',
    wudaoPlayerB: ''
  };
}

function normalizeSummaryGame(val) {
  if (val === 'hidden' || val === 'auto' || val === 'champion' || val === 'standings' || val === 'parade') return val;
  const n = parseInt(val, 10);
  if (!isNaN(n) && n >= 0 && n < 16) return n;
  return 'auto';
}

function normalizeState(s) {
  if (typeof s.maxGames !== 'number' || !isFinite(s.maxGames)) s.maxGames = 5;
  s.maxGames = Math.max(1, Math.min(12, Math.round(s.maxGames)));
  if (typeof s.heroLimit !== 'number' || !isFinite(s.heroLimit)) s.heroLimit = 1;
  s.heroLimit = Math.max(1, Math.min(s.maxGames, Math.round(s.heroLimit)));
  if (!Array.isArray(s.players)) s.players = [];

  s.players.forEach(p => {
    p.id = p.id || '未命名';
    p.avatar = p.avatar || '';
    p.tier = p.tier || '';
    p.damage = p.damage || '';
    p.heroes = Array.isArray(p.heroes) ? p.heroes : [];
    p.kills  = Array.isArray(p.kills)  ? p.kills  : [];
    p.ranks  = Array.isArray(p.ranks)  ? p.ranks  : [];
    p.dead   = Array.isArray(p.dead)   ? p.dead   : [];
    p.wudaoScore = typeof p.wudaoScore === 'number' ? p.wudaoScore : 0;
    p.votes  = typeof p.votes === 'number' ? p.votes : 0;
    p.profile = Object.assign(defaultProfile(), (p.profile && typeof p.profile === 'object') ? p.profile : {});
    Object.keys(p.profile).forEach(k => {
      if (typeof p.profile[k] !== 'string') p.profile[k] = String(p.profile[k] == null ? '' : p.profile[k]);
    });
    p.profile.tianrenRank = tianrenRankOf(p.profile.tianrenScore);

    while (p.heroes.length < s.maxGames) p.heroes.push('');
    while (p.kills.length  < s.maxGames) p.kills.push(0);
    while (p.ranks.length  < s.maxGames) p.ranks.push(null);
    while (p.dead.length   < s.maxGames) p.dead.push(false);

    p.heroes = p.heroes.slice(0, s.maxGames);
    p.kills  = p.kills.slice(0, s.maxGames);
    p.ranks  = p.ranks.slice(0, s.maxGames);
    p.dead   = p.dead.slice(0, s.maxGames).map(Boolean);
  });

  if (typeof s.currentGame !== 'number' || !isFinite(s.currentGame)) s.currentGame = 0;
  s.currentGame = Math.max(0, Math.min(s.maxGames - 1, Math.round(s.currentGame)));
  const th = Number(s.threshold);
  s.threshold = (!isFinite(th) || th <= 0) ? DEFAULT_THRESHOLD : Math.round(Math.min(9999, th) * 100) / 100;
  if (typeof s.visible !== 'boolean') s.visible = true;
  if (typeof s.scoreboardCollapsed !== 'boolean') s.scoreboardCollapsed = false;
  if (s.cardPlayerId === undefined) s.cardPlayerId = null;
  if (!DISPLAY_MODES.includes(s.displayMode)) s.displayMode = 'hero-wall';
  if (typeof s.liveBoardVisible !== 'boolean') s.liveBoardVisible = true;
  if (typeof s.cardVisible !== 'boolean') s.cardVisible = true;
  if (typeof s.highlightVisible !== 'boolean') s.highlightVisible = false;
  if (typeof s.wudaoEnabled !== 'boolean') s.wudaoEnabled = false;
  if (typeof s.showWudaoCol !== 'boolean') s.showWudaoCol = false;
  if (typeof s.wudaoMatchVisible !== 'boolean') s.wudaoMatchVisible = false;
  if (typeof s.wudaoPlayerA !== 'string') s.wudaoPlayerA = '';
  if (typeof s.wudaoPlayerB !== 'string') s.wudaoPlayerB = '';
  if (!s.parade || typeof s.parade !== 'object') s.parade = { visible: false, playerId: null, auto: false };
  if (typeof s.parade.visible !== 'boolean') s.parade.visible = false;
  if (typeof s.parade.auto !== 'boolean') s.parade.auto = false;
  if (s.parade.playerId === undefined) s.parade.playerId = null;
  s.summaryGame = normalizeSummaryGame(s.summaryGame);
  return s;
}

let state = defaultData();

if (fs.existsSync(DATA_FILE)) {
  try {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    state = normalizeState(Object.assign(defaultData(), saved));
    while (state.players.length < 8) state.players.push(defaultPlayer(state.players.length + 1));
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2));
    console.log('✅ 已加载数据:', DATA_FILE);
  } catch (e) { console.error('❌ 读取数据失败', e); }
} else {
  normalizeState(state);
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2)); } catch (e) {}
}

function saveData() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2)); } catch (e) { console.error('❌ 保存失败:', e.message); }
}

function calcRankPoints(rank) {
  if (!rank) return 0;
  switch (rank) {
    case 1: return 1.2;
    case 2: return 0.9;
    case 3: return 0.5;
    case 4: return 0.4;
    case 5: return 0.3;
    case 6: return 0.2;
    case 7: return 0.1;
    default: return 0;
  }
}
function calcGameScore(kills, rank) {
  return (kills || 0) * 1 + calcRankPoints(rank);
}

function computeStandings(s) {
  const { maxGames, threshold, wudaoEnabled } = s;
  const players = s.players.map((p, idx) => {
    const wudaoScore = wudaoEnabled ? (p.wudaoScore || 0) : 0;
    let total = wudaoScore;
    const games = [];
    for (let g = 0; g < maxGames; g++) {
      const kills = p.kills[g] || 0;
      const rank = p.ranks[g];
      const hero = p.heroes ? (p.heroes[g] || '') : '';
      const dead = !!(p.dead && p.dead[g]);
      const killPoints = kills * 1;
      const rankPoints = calcRankPoints(rank);
      const gameTotal = killPoints + rankPoints;
      const totalBefore = total;
      total += gameTotal;
      games.push({ kills, rank, hero, dead, killPoints, rankPoints, gameTotal, totalBefore });
    }
    return {
      id: p.id, avatar: p.avatar || '', tier: p.tier || '', damage: p.damage || '',
      wudaoScore,
      rawWudaoScore: p.wudaoScore || 0,
      total, games, votes: p.votes, index: idx
    };
  });

  let championId = null; let championGame = -1;
  const running = players.map(p => p.wudaoScore || 0);
  for (let g = 0; g < maxGames; g++) {
    players.forEach((p, i) => {
      if (running[i] >= threshold && p.games[g].rank === 1) {
        if (championId === null || g < championGame) { championId = p.id; championGame = g; }
      }
    });
    players.forEach((p, i) => { running[i] += p.games[g].gameTotal; });
  }
  const allDone = s.players.every(p => p.ranks[maxGames - 1] !== null && p.ranks[maxGames - 1] !== undefined);
  if (championId === null && allDone && players.length > 0) {
    const best = [...players].sort((a, b) => b.total - a.total)[0];
    if (best) championId = best.id;
  }
  players.forEach(p => { p.isChampion = (p.id === championId); });
  players.sort((a, b) => {
    if (a.isChampion && !b.isChampion) return -1;
    if (!a.isChampion && b.isChampion) return 1;
    return b.total - a.total;
  });
  players.forEach((p, i) => p.place = i + 1);
  return players.map(({ index, ...rest }) => rest);
}

let clients = [];
function broadcast() {
  const standings = computeStandings(state);
  const payload = JSON.stringify({ ...state, standings, ranks: { qv: RANK_QV, tianren: RANK_TIANREN } });
  clients.forEach(client => { try { client.res.write(`data: ${payload}\n\n`); } catch (e) {} });
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const client = { id: Date.now() + Math.random(), res };
  clients.push(client);
  res.write(`data: ${JSON.stringify({ ...state, standings: computeStandings(state), ranks: { qv: RANK_QV, tianren: RANK_TIANREN } })}\n\n`);
  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 25000);
  req.on('close', () => { clearInterval(heartbeat); clients = clients.filter(c => c.id !== client.id); });
});

app.get('/api/state', (req, res) => {
  res.json({
    ...state,
    standings: computeStandings(state),
    ranks: { qv: RANK_QV, tianren: RANK_TIANREN },
    assets: {
      heroes: getAssetFiles('heroes'),
      heroIcons: getAssetFiles('hero_icons'),
      posters: getAssetFiles('posters'),
      avatars: getAssetFiles('avatars'),
      ads: getAssetFiles('ads')
    }
  });
});

app.post('/api/update', (req, res) => {
  const ns = req.body;
  if (!ns.players || !Array.isArray(ns.players)) return res.status(400).json({ error: '无效数据' });
  if (ns.players.length < 2 || ns.players.length > MAX_PLAYERS) return res.status(400).json({ error: `数量 2-${MAX_PLAYERS}` });

  state.players = ns.players.map((p, i) => {
    const old = state.players.find(op => op.id === p.id) || state.players[i] || {};
    return {
      ...old, ...p,
      tier: p.tier !== undefined ? p.tier : (old.tier || ''),
      damage: p.damage !== undefined ? p.damage : (old.damage || ''),
      heroes: Array.isArray(p.heroes) ? p.heroes : (old.heroes || []),
      kills: Array.isArray(p.kills) ? p.kills : (old.kills || []),
      ranks: Array.isArray(p.ranks) ? p.ranks : (old.ranks || []),
      dead: Array.isArray(p.dead) ? p.dead.map(Boolean) : (old.dead || []),
      wudaoScore: typeof p.wudaoScore === 'number' ? p.wudaoScore : (old.wudaoScore || 0),
      profile: (p.profile && typeof p.profile === 'object') ? p.profile : (old.profile || defaultProfile())
    };
  });

  if (ns.currentGame !== undefined) state.currentGame = ns.currentGame;
  if (ns.threshold !== undefined) state.threshold = ns.threshold;
  if (ns.maxGames !== undefined) state.maxGames = ns.maxGames;
  if (ns.heroLimit !== undefined) state.heroLimit = ns.heroLimit;
  if (ns.visible !== undefined) state.visible = ns.visible;
  if (ns.scoreboardCollapsed !== undefined) state.scoreboardCollapsed = ns.scoreboardCollapsed;
  if (ns.cardPlayerId !== undefined) state.cardPlayerId = ns.cardPlayerId;
  if (ns.displayMode !== undefined && DISPLAY_MODES.includes(ns.displayMode)) state.displayMode = ns.displayMode;
  if (typeof ns.liveBoardVisible === 'boolean') state.liveBoardVisible = ns.liveBoardVisible;
  if (typeof ns.cardVisible === 'boolean') state.cardVisible = ns.cardVisible;
  if (typeof ns.highlightVisible === 'boolean') state.highlightVisible = ns.highlightVisible;
  if (typeof ns.wudaoEnabled === 'boolean') {
    state.wudaoEnabled = ns.wudaoEnabled;
    if (!state.wudaoEnabled) {
      state.showWudaoCol = false;
      state.wudaoMatchVisible = false;
    }
  }
  if (typeof ns.showWudaoCol === 'boolean') state.showWudaoCol = ns.showWudaoCol;
  if (typeof ns.wudaoMatchVisible === 'boolean') state.wudaoMatchVisible = ns.wudaoMatchVisible;
  if (typeof ns.wudaoPlayerA === 'string') state.wudaoPlayerA = ns.wudaoPlayerA;
  if (typeof ns.wudaoPlayerB === 'string') state.wudaoPlayerB = ns.wudaoPlayerB;
  if (ns.summaryGame !== undefined) state.summaryGame = normalizeSummaryGame(ns.summaryGame);

  normalizeState(state);
  saveData();
  broadcast();
  res.json({ ok: true, standings: computeStandings(state) });
});

app.post('/api/display/mode', (req, res) => {
  const {
    mode, liveBoardVisible, cardVisible, cardPlayerId, summaryGame, highlightVisible,
    wudaoEnabled, showWudaoCol, wudaoMatchVisible, wudaoPlayerA, wudaoPlayerB
  } = req.body || {};

  if (mode && DISPLAY_MODES.includes(mode)) state.displayMode = mode;
  if (typeof liveBoardVisible === 'boolean') state.liveBoardVisible = liveBoardVisible;
  if (typeof cardVisible === 'boolean') state.cardVisible = cardVisible;
  if (typeof highlightVisible === 'boolean') state.highlightVisible = highlightVisible;
  if (cardPlayerId !== undefined) state.cardPlayerId = cardPlayerId;
  if (summaryGame !== undefined) state.summaryGame = normalizeSummaryGame(summaryGame);
  if (typeof wudaoEnabled === 'boolean') {
    state.wudaoEnabled = wudaoEnabled;
    if (!wudaoEnabled) {
      state.showWudaoCol = false;
      state.wudaoMatchVisible = false;
    }
  }
  if (typeof showWudaoCol === 'boolean') state.showWudaoCol = state.wudaoEnabled ? showWudaoCol : false;
  if (typeof wudaoMatchVisible === 'boolean') state.wudaoMatchVisible = state.wudaoEnabled ? wudaoMatchVisible : false;
  if (typeof wudaoPlayerA === 'string') state.wudaoPlayerA = wudaoPlayerA;
  if (typeof wudaoPlayerB === 'string') state.wudaoPlayerB = wudaoPlayerB;

  saveData();
  broadcast();
  res.json({ ok: true });
});

app.post('/api/parade', (req, res) => {
  const { visible, playerId, auto } = req.body || {};
  if (typeof visible === 'boolean') state.parade.visible = visible;
  if (typeof auto === 'boolean') state.parade.auto = auto;
  if (playerId !== undefined) state.parade.playerId = playerId || null;
  if (state.parade.playerId && !state.players.some(p => p.id === state.parade.playerId)) {
    state.parade.playerId = state.players[0] ? state.players[0].id : null;
  }
  saveData();
  broadcast();
  res.json({ ok: true, parade: state.parade });
});

// 上传选手头像：base64 写入 public/avatars，返回文件名
app.post('/api/avatar', (req, res) => {
  const { data } = req.body || {};
  if (typeof data !== 'string' || !data.startsWith('data:image/')) {
    return res.status(400).json({ error: '无效图片' });
  }
  const m = data.match(/^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/);
  if (!m) return res.status(400).json({ error: '仅支持 png/jpg/webp/gif' });
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 4 * 1024 * 1024) return res.status(400).json({ error: '图片不能超过 4MB' });
  const dir = path.join(__dirname, 'public', 'avatars');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = `upload_${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(dir, file), buf);
  res.json({ ok: true, file });
});

// ===== B 站直播间代理（状态 + 取流地址，解决浏览器跨域 / Referer） =====
const BILI_ROOM_ID = process.env.BILI_ROOM_ID || '22609839';
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const BILI_ROOM_URL = `https://live.bilibili.com/${BILI_ROOM_ID}`;
const BILI_CACHE_TTL = 12 * 1000;
let biliCookie = '';
let biliCookieAt = 0;
let liveCache = { at: 0, data: null };

function httpsGet(url, headers = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: 10000 }, resp => {
      if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location && redirects < 3) {
        resp.resume();
        const next = new URL(resp.headers.location, url).toString();
        resolve(httpsGet(next, headers, redirects + 1));
        return;
      }
      const chunks = [];
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => resolve({
        status: resp.statusCode || 0,
        headers: resp.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('timeout', () => req.destroy(new Error('B站请求超时')));
    req.on('error', reject);
  });
}

function mergeCookies(oldCookie, setCookieHeaders) {
  const map = new Map();
  (oldCookie || '').split(';').map(s => s.trim()).filter(Boolean).forEach(kv => {
    const i = kv.indexOf('=');
    if (i > 0) map.set(kv.slice(0, i), kv.slice(i + 1));
  });
  (setCookieHeaders || []).forEach(c => {
    const pair = String(c).split(';')[0];
    const i = pair.indexOf('=');
    if (i > 0) map.set(pair.slice(0, i), pair.slice(i + 1));
  });
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

// 先访问一次 B 站主页拿基础 cookie（buvid3 等），降低被风控概率
async function warmBiliCookie(force) {
  const fresh = Date.now() - biliCookieAt < 30 * 60 * 1000;
  if (!force && biliCookie && fresh) return biliCookie;
  try {
    const r = await httpsGet('https://www.bilibili.com/', {
      'User-Agent': BILI_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      ...(biliCookie ? { Cookie: biliCookie } : {})
    });
    if (r.headers['set-cookie'] && r.headers['set-cookie'].length) {
      biliCookie = mergeCookies(biliCookie, r.headers['set-cookie']);
      biliCookieAt = Date.now();
    }
  } catch (e) { /* cookie 预热失败不阻断，接口仍可能直接可用 */ }
  return biliCookie;
}

async function biliGetJSON(apiUrl, retryFlag) {
  await warmBiliCookie(false);
  const headers = {
    'User-Agent': BILI_UA,
    Referer: BILI_ROOM_URL,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    ...(biliCookie ? { Cookie: biliCookie } : {})
  };
  const r = await httpsGet(apiUrl, headers);
  const risk = r.status !== 200 || /"-352"|-412|请求过于频繁|风控/.test(r.body.slice(0, 600));
  if (risk && !retryFlag) {
    await warmBiliCookie(true);
    return biliGetJSON(apiUrl, true);
  }
  return JSON.parse(r.body);
}

function parseV2PlayInfo(json) {
  const playurl = json && json.data && json.data.playurl_info && json.data.playurl_info.playurl;
  if (!playurl || !Array.isArray(playurl.stream)) return '';
  const stream = playurl.stream.find(s => s.protocol_name === 'http_stream') || playurl.stream[0];
  const formats = (stream && stream.format) || [];
  const fmt = formats.find(f => f.format_name === 'flv') || formats[0];
  const codecs = (fmt && fmt.codec) || [];
  const codec = codecs.find(c => c.codec_name === 'avc') || codecs[0];
  if (!codec || !codec.base_url || !Array.isArray(codec.url_info) || !codec.url_info[0]) return '';
  const info = codec.url_info[0];
  const host = info.host || '';
  if (!host) return '';
  const extra = info.extra || '';
  return host + codec.base_url + extra; // extra 通常已以 ? 开头
}

app.get('/api/bilibili-live', async (req, res) => {
  const fresh = req.query.fresh === '1';
  const now = Date.now();
  if (!fresh && liveCache.data && now - liveCache.at < BILI_CACHE_TTL) {
    return res.json(liveCache.data);
  }
  try {
    const info = await biliGetJSON(
      `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${BILI_ROOM_ID}`
    );
    const liveStatus = Number(info && info.data && info.data.live_status) || 0;
    let url = '';

    if (liveStatus === 1) {
      // 优先旧版 playUrl 接口，结构最简单（data.durl[0].url）
      try {
        const play = await biliGetJSON(
          `https://api.live.bilibili.com/xlive/web-room/v1/playUrl/playUrl?cid=${BILI_ROOM_ID}&platform=web&qn=10000`
        );
        url = (play && play.data && play.data.durl && play.data.durl[0] && play.data.durl[0].url) || '';
      } catch (e) { url = ''; }

      // 兜底：getRoomPlayInfo v2，自行拼接 host + base_url + extra
      if (!url) {
        const v2 = await biliGetJSON(
          `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${BILI_ROOM_ID}` +
          '&protocol=0,1&format=0,1,2&codec=0,1&qn=10000&platform=web&ptype=8'
        );
        url = parseV2PlayInfo(v2);
      }
    }

    const out = { live_status: liveStatus, url, room_url: BILI_ROOM_URL };
    // 未开播或成功取到流都缓存；开播但没取到地址时不长期缓存，方便下个轮询重试
    if (liveStatus !== 1 || url) liveCache = { at: now, data: out };
    res.json(out);
  } catch (e) {
    if (liveCache.data) return res.json(Object.assign({ stale: true }, liveCache.data));
    res.status(502).json({
      live_status: 0, url: '', room_url: BILI_ROOM_URL,
      error: 'bilibili_upstream_error'
    });
  }
});

// 选手巡礼：自动轮播
setInterval(() => {
  if (!state.parade.auto || !state.parade.visible) return;
  const ids = state.players.map(p => p.id).filter(Boolean);
  if (!ids.length) return;
  const cur = ids.indexOf(state.parade.playerId);
  state.parade.playerId = ids[(cur + 1) % ids.length];
  saveData();
  broadcast();
}, 10000);

app.post('/api/reset', (req, res) => {
  state = defaultData();
  ipVotes = {};
  saveVotes();
  saveData();
  broadcast();
  res.json({ ok: true });
});

app.post('/api/add-player', (req, res) => {
  if (state.players.length >= MAX_PLAYERS) return res.status(400).json({ error: `最多 ${MAX_PLAYERS} 名` });
  state.players.push(defaultPlayer(state.players.length + 1));
  saveData();
  broadcast();
  res.json({ ok: true, state });
});

app.post('/api/game/current', (req, res) => {
  const g = parseInt((req.body || {}).game);
  if (isNaN(g) || g < 0 || g >= state.maxGames) return res.status(400).json({ error: '无效局数' });
  state.currentGame = g;
  saveData();
  broadcast();
  res.json({ ok: true });
});

app.get('/api/player/vote/quota', (req, res) => {
  const q = getQuota(clientIpOf(req));
  res.json({ quota: VOTE_QUOTA, remaining: q.remaining, resetAt: q.resetAt, windowHours: 24 });
});

app.post('/api/player/vote', (req, res) => {
  const { id, amount } = req.body || {};
  if (!id || !amount || amount <= 0) return res.status(400).json({ error: '无效的投票' });
  if (amount > VOTE_QUOTA) return res.status(400).json({ error: `单次最多投 ${VOTE_QUOTA}` });
  const clientIp = clientIpOf(req);
  const quota = getQuota(clientIp);
  if (quota.remaining < amount) {
    return res.status(403).json({
      error: `额度不足，24 小时内剩余 ${quota.remaining} 点`,
      remainingVotes: quota.remaining,
      resetAt: quota.resetAt
    });
  }
  const idx = state.players.findIndex(p => p.id === id);
  if (idx < 0) return res.status(404).json({ error: '未找到该选手' });

  const rec = ipVotes[clientIp] || (ipVotes[clientIp] = { used: 0, since: Date.now() });
  rec.used += amount;
  saveVotes();

  state.players[idx].votes = (state.players[idx].votes || 0) + amount;
  saveData();
  broadcast();
  res.json({
    ok: true,
    remainingVotes: Math.max(0, VOTE_QUOTA - rec.used),
    resetAt: rec.since + VOTE_WINDOW_MS
  });
});

app.listen(PORT, () => { console.log(`✅ 服务已启动: http://localhost:${PORT}`); });