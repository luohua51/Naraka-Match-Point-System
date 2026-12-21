const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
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

let ipVotes = {};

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
const DISPLAY_MODES = ['hero-wall', 'scoreboard', 'hidden'];
const DEFAULT_THRESHOLD = 12.5;

function defaultPlayer(i) {
  return {
    id: `选手${i}`, avatar: '', tier: '', damage: '',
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
  for (let i = 1; i <= 12; i++) players.push(defaultPlayer(i));
  return {
    players,
    currentGame: 0,
    threshold: DEFAULT_THRESHOLD,
    maxGames: 5,
    visible: true,
    scoreboardCollapsed: false,
    champion: null,
    cardPlayerId: null,
    displayMode: 'hero-wall',
    liveBoardVisible: true,
    cardVisible: true,
    summaryGame: 'auto',
    wudaoEnabled: false,
    showWudaoCol: false,
    wudaoMatchVisible: false,
    wudaoPlayerA: '',
    wudaoPlayerB: ''
  };
}

function normalizeSummaryGame(val) {
  if (val === 'hidden' || val === 'auto' || val === 'champion') return val;
  const n = parseInt(val, 10);
  if (!isNaN(n) && n >= 0 && n < 5) return n;
  return 'auto';
}

function normalizeState(s) {
  if (typeof s.maxGames !== 'number') s.maxGames = 5;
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

    while (p.heroes.length < s.maxGames) p.heroes.push('');
    while (p.kills.length  < s.maxGames) p.kills.push(0);
    while (p.ranks.length  < s.maxGames) p.ranks.push(null);
    while (p.dead.length   < s.maxGames) p.dead.push(false);

    p.heroes = p.heroes.slice(0, s.maxGames);
    p.kills  = p.kills.slice(0, s.maxGames);
    p.ranks  = p.ranks.slice(0, s.maxGames);
    p.dead   = p.dead.slice(0, s.maxGames).map(Boolean);
  });

  if (typeof s.currentGame !== 'number') s.currentGame = 0;
  if (typeof s.threshold !== 'number' || [39, 19, 28, 12].includes(s.threshold)) {
    s.threshold = DEFAULT_THRESHOLD;
  }
  if (typeof s.visible !== 'boolean') s.visible = true;
  if (typeof s.scoreboardCollapsed !== 'boolean') s.scoreboardCollapsed = false;
  if (s.cardPlayerId === undefined) s.cardPlayerId = null;
  if (!DISPLAY_MODES.includes(s.displayMode)) s.displayMode = 'hero-wall';
  if (typeof s.liveBoardVisible !== 'boolean') s.liveBoardVisible = true;
  if (typeof s.cardVisible !== 'boolean') s.cardVisible = true;
  if (typeof s.wudaoEnabled !== 'boolean') s.wudaoEnabled = false;
  if (typeof s.showWudaoCol !== 'boolean') s.showWudaoCol = false;
  if (typeof s.wudaoMatchVisible !== 'boolean') s.wudaoMatchVisible = false;
  if (typeof s.wudaoPlayerA !== 'string') s.wudaoPlayerA = '';
  if (typeof s.wudaoPlayerB !== 'string') s.wudaoPlayerB = '';
  s.summaryGame = normalizeSummaryGame(s.summaryGame);
  return s;
}

let state = defaultData();

if (fs.existsSync(DATA_FILE)) {
  try {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    state = normalizeState(Object.assign(defaultData(), saved));
    while (state.players.length < 12) state.players.push(defaultPlayer(state.players.length + 1));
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
    case 3: return 0.7;
    case 4:
    case 5:
    case 6: return 0.5;
    case 7: return 0.4;
    case 8: return 0.3;
    case 9: return 0.2;
    case 10: return 0.1;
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
  const payload = JSON.stringify({ ...state, standings });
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
  res.write(`data: ${JSON.stringify({ ...state, standings: computeStandings(state) })}\n\n`);
  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 25000);
  req.on('close', () => { clearInterval(heartbeat); clients = clients.filter(c => c.id !== client.id); });
});

app.get('/api/state', (req, res) => {
  res.json({
    ...state,
    standings: computeStandings(state),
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
      wudaoScore: typeof p.wudaoScore === 'number' ? p.wudaoScore : (old.wudaoScore || 0)
    };
  });

  if (ns.currentGame !== undefined) state.currentGame = ns.currentGame;
  if (ns.threshold !== undefined) state.threshold = ns.threshold;
  if (ns.maxGames !== undefined) state.maxGames = ns.maxGames;
  if (ns.visible !== undefined) state.visible = ns.visible;
  if (ns.scoreboardCollapsed !== undefined) state.scoreboardCollapsed = ns.scoreboardCollapsed;
  if (ns.cardPlayerId !== undefined) state.cardPlayerId = ns.cardPlayerId;
  if (ns.displayMode !== undefined && DISPLAY_MODES.includes(ns.displayMode)) state.displayMode = ns.displayMode;
  if (typeof ns.liveBoardVisible === 'boolean') state.liveBoardVisible = ns.liveBoardVisible;
  if (typeof ns.cardVisible === 'boolean') state.cardVisible = ns.cardVisible;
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
    mode, liveBoardVisible, cardVisible, cardPlayerId, summaryGame,
    wudaoEnabled, showWudaoCol, wudaoMatchVisible, wudaoPlayerA, wudaoPlayerB
  } = req.body || {};

  if (mode && DISPLAY_MODES.includes(mode)) state.displayMode = mode;
  if (typeof liveBoardVisible === 'boolean') state.liveBoardVisible = liveBoardVisible;
  if (typeof cardVisible === 'boolean') state.cardVisible = cardVisible;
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

app.post('/api/reset', (req, res) => {
  state = defaultData();
  ipVotes = {};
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

app.post('/api/player/vote', (req, res) => {
  const { id, amount } = req.body || {};
  if (!id || !amount || amount <= 0) return res.status(400).json({ error: '无效的投票' });
  if (amount > 100) return res.status(400).json({ error: '单次最多投 100' });
  let clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  if (clientIp.includes(',')) clientIp = clientIp.split(',')[0].trim();
  const currentIpVotes = ipVotes[clientIp] || 0;
  if (currentIpVotes + amount > 100) return res.status(403).json({ error: '您的 100 点额度已用完' });
  const idx = state.players.findIndex(p => p.id === id);
  if (idx < 0) return res.status(404).json({ error: '未找到该选手' });
  ipVotes[clientIp] = currentIpVotes + amount;
  state.players[idx].votes = (state.players[idx].votes || 0) + amount;
  saveData();
  broadcast();
  res.json({ ok: true, remainingVotes: 100 - ipVotes[clientIp] });
});

app.listen(PORT, () => { console.log(`✅ 服务已启动: http://localhost:${PORT}`); });