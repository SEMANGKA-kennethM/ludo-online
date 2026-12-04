// Boom Boom sync agent for the N100 (home PC). Runs forever, no packages needed (Node 18+).
//  - Every 30 s it asks the game server for its scores and unfinished games, and saves them here.
//  - If the server restarted and lost them (Render redeploy or restart), it pushes this copy back.
//  - Keeps one dated backup per day (last 90 days).
// Config: config.json next to this file: { "server": "https://...onrender.com", "token": "..." }
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const DATA = path.join(DIR, 'data');
const BACKUPS = path.join(DATA, 'backups');
const LATEST = path.join(DATA, 'latest.json');
const LOG = path.join(DATA, 'sync.log');
const EVERY_MS = 30 * 1000;
const KEEP_DAYS = 90;

// Windows PowerShell can save the file with a byte-order mark, which JSON.parse rejects
const config = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8').replace(/^﻿/, ''));
fs.mkdirSync(BACKUPS, { recursive: true });

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  process.stdout.write(line);
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2 * 1024 * 1024) fs.renameSync(LOG, LOG + '.old');
    fs.appendFileSync(LOG, line);
  } catch { /* logging must never stop the sync */ }
}

function writeAtomic(file, text) {
  fs.writeFileSync(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
}

function readLatest() {
  try { return JSON.parse(fs.readFileSync(LATEST, 'utf8')); } catch { return null; }
}

function dailyBackup(text) {
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(BACKUPS, `boom-${day}.json`);
  writeAtomic(file, text);                       // today's backup is kept up to date all day
  const cutoff = Date.now() - KEEP_DAYS * 86400 * 1000;
  for (const f of fs.readdirSync(BACKUPS)) {
    const full = path.join(BACKUPS, f);
    if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
  }
}

const auth = { authorization: 'Bearer ' + config.token };
let boot = '', rev = -1;

async function tick() {
  const url = `${config.server}/api/sync/export?boot=${boot}&rev=${rev}`;
  const r = await fetch(url, { headers: auth, signal: AbortSignal.timeout(90000) });
  if (r.status === 204) return EVERY_MS;                // nothing changed
  if (!r.ok) throw new Error(`export HTTP ${r.status}`);
  const j = await r.json();

  if (!j.restored) {
    // The server started fresh: give it our copy first (never overwrite ours with its empty one)
    const mine = readLatest() || { leaderboard: [], games: [] };
    const res = await fetch(`${config.server}/api/sync/import`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify(mine), signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) throw new Error(`import HTTP ${res.status}`);
    const out = await res.json();
    log(`server restarted (boot ${j.bootId}): restored ${mine.leaderboard.length} names, ${mine.games.length} games (merged ${out.names}/${out.games})`);
    boot = ''; rev = -1;
    return 1000;                                        // fetch and save the merged result right away
  }

  const text = JSON.stringify(j.data);
  writeAtomic(LATEST, text);
  dailyBackup(text);
  if (j.bootId !== boot) log(`connected to server boot ${j.bootId}`);
  boot = j.bootId; rev = j.rev;
  return EVERY_MS;
}

let failures = 0;
async function loop() {
  let next = EVERY_MS;
  try { next = await tick(); if (failures) log('back online'); failures = 0; }
  catch (e) { if (failures++ % 20 === 0) log('sync failed: ' + e.message); }
  setTimeout(loop, next);
}
log(`Boom Boom sync started for ${config.server}`);
loop();
