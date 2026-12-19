// Runs Laurels.
//   /app/                 the dashboard: kudos, people, values, rewards and settings
//   /slack/commands       where Slack sends /kudos
//   /slack/interactive    where Slack sends the kudos form
//   /teams/messages       where a Teams outgoing webhook sends messages
// Settings:
//   PORT, HOST                     where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   LAURELS_PASSWORD               the dashboard password (needed when not on your own computer)
//   LAURELS_PUBLIC_URL             the address Slack reaches Laurels at, like https://kudos.yourcompany.com
//   LAURELS_SLACK_TOKEN            the Slack bot token, xoxb-... (or enter it in Settings)
//   LAURELS_SLACK_SIGNING_SECRET   the Slack app's signing secret (or enter it in Settings)
//   LAURELS_TEAMS_TOKEN            the Teams outgoing webhook's security token (or enter it in Settings)
//   LAURELS_DATA_DIR               where everything is kept (default ./data)
//   LAURELS_TRUST_PROXY            set to 1 behind a proxy such as Render's
//   LAURELS_SECRET                 signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, InputError } from './src/store.js';
import { parseSlackText, checkKudos, kudosLine } from './src/kudos.js';
import { verifySlack, manifest, kudosBlocks, kudosModal, readModal, slackApi } from './src/slack.js';
import { verifyTeams, parseTeams } from './src/teams.js';
import { digestDue, writeDigest } from './src/digest.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const DAY = 86400e3;

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'logo-on-dark.svg', 'favicon.svg'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch, schedule = true } = {}) {
  const dir = dataDir ?? env.LAURELS_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir, { now });
  const password = env.LAURELS_PASSWORD || '';
  const trustProxy = env.LAURELS_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const secrets = () => ({
    slackToken: env.LAURELS_SLACK_TOKEN || store.config.slack.token,
    slackSigning: env.LAURELS_SLACK_SIGNING_SECRET || store.config.slack.signingSecret,
    teamsToken: env.LAURELS_TEAMS_TOKEN || store.config.teams.token,
  });
  const slack = (method, body) => slackApi(secrets().slackToken, { fetch: doFetch, base: env.LAURELS_SLACK_API_BASE || undefined })(method, body);
  let publicUrl = (env.LAURELS_PUBLIC_URL || store.config.publicUrl || '').replace(/\/+$/, '');

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => {
    const fwd = req.headers['x-forwarded-for'];
    return trustProxy ? String(fwd || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;
  };
  const originOf = (req) => {
    const proto = trustProxy && req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : req.socket.encrypted ? 'https' : 'http';
    const host = trustProxy && req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : req.headers.host;
    return host ? `${proto}://${host}` : '';
  };
  const isAdmin = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'admin' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max = 200000) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > max) throw new InputError('That\'s too big.'); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const b = await readBody(req);
    try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  /** Fills in people's display names from Slack, in the background. */
  async function learnNames(ids) {
    if (!secrets().slackToken) return;
    for (const uid of ids) {
      const p = store.people[store.key('slack', uid)];
      if (p?.fetchedAt && now() - Date.parse(p.fetchedAt) < 7 * DAY) continue;
      try {
        const { user } = await slack('users.info', { user: uid });
        store.remember('slack', uid, user.profile?.display_name || user.real_name || user.name, { lookedUp: true });
        store.people[store.key('slack', uid)].fetchedAt = store.iso();
        store.people[store.key('slack', uid)].bot = Boolean(user.is_bot);
      } catch (e) { log(`Couldn't look up a Slack name: ${e.message}`); }
    }
    store.save();
  }
  /** Tells each person they got kudos, by direct message, if that's turned on. */
  async function notifyRecipients(k) {
    if (!store.settings.notifyRecipients || !secrets().slackToken) return;
    for (const r of k.recipients) {
      try { await slack('chat.postMessage', { channel: r.id, text: `${kudosLine({ ...k, giverName: store.nameOf('slack', k.giverId, k.giverName), recipients: [{ name: 'you' }] })}.${k.points ? ` You have ${store.balance('slack', r.id)} points.` : ''}` }); } catch (e) { log(`Couldn't send a kudos note: ${e.message}`); }
    }
  }

  const help = () => [
    '*Give kudos:* `/kudos @name for what they did`, or just `/kudos` for a form.',
    store.settings.pointsOn ? `*Points:* add \`+10\` to give each person 10 points. You have ${store.settings.allowance} to give each month.` : '',
    store.settings.values.length ? `*Values:* add ${store.settings.values.map((v) => `\`#${v}\``).join(' ')}.` : '',
    '*Also:* `/kudos me` for your kudos and points, `/kudos top` for this month\'s most thanked' + (store.settings.rewards.length ? ', `/kudos rewards` to see rewards.' : '.'),
  ].filter(Boolean).join('\n');
  const ephemeral = (text) => ({ response_type: 'ephemeral', text });
  function me(platform, pid) {
    const month = store.month();
    const mine = store.kudos.filter((k) => k.platform === platform && k.recipients.some((r) => r.id === pid));
    const thisMonth = mine.filter((k) => store.month(Date.parse(k.at)) === month).length;
    return `You've had ${thisMonth} kudos this month and ${mine.length} in all.${store.settings.pointsOn ? ` You have ${store.balance(platform, pid)} points, and ${Math.max(0, store.settings.allowance - store.given(platform, pid))} left to give this month.` : ''}`;
  }
  function top(platform) {
    const month = store.month();
    const counts = new Map();
    for (const k of store.kudos) if (k.platform === platform && store.month(Date.parse(k.at)) === month) for (const r of k.recipients) counts.set(r.id, (counts.get(r.id) ?? 0) + 1);
    const list = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    return list.length ? `Most thanked this month:\n${list.map(([pid, n], i) => `${i + 1}. ${store.nameOf(platform, pid)}: ${n}`).join('\n')}` : 'No kudos yet this month. Be the first.';
  }
  const rewardsText = () => (store.settings.rewards.length ? `Rewards:\n${store.settings.rewards.map((r, i) => `${i + 1}. ${r.name}: ${r.points} points${r.note ? ` (${r.note})` : ''}`).join('\n')}\nAsk for one with /kudos redeem and its number.` : 'There are no rewards set up yet.');

  /** Handles the words after /kudos (or after @Laurels in Teams) that aren't kudos. Returns text or null. */
  function command(platform, pid, name, word, rest) {
    if (word === 'help' || word === '?') return help();
    if (word === 'me') return me(platform, pid);
    if (word === 'top') return top(platform);
    if (word === 'rewards') return rewardsText();
    if (word === 'redeem') {
      try { const r = store.redeem(platform, pid, name, rest); return `Asked for "${r.reward}" (${r.points} points). Whoever runs Laurels will be in touch.`; } catch (e) { if (e instanceof InputError) return e.message; throw e; }
    }
    return null;
  }

  // ----- Slack -----
  async function slackCommand(req, res, raw) {
    const f = new URLSearchParams(raw);
    const text = (f.get('text') ?? '').trim();
    const uid = f.get('user_id');
    const [word, ...rest] = text.split(/\s+/);
    if (!text) {
      try { await slack('views.open', { trigger_id: f.get('trigger_id'), view: kudosModal({ channelId: f.get('channel_id'), settings: store.settings }) }); return send(res, 200, {}); } catch (e) { return send(res, 200, ephemeral(`Couldn't open the kudos form (${e.message}). You can also type /kudos @name for what they did.`)); }
    }
    const reply = command('slack', uid, f.get('user_name'), word.toLowerCase(), rest.join(' '));
    if (reply) return send(res, 200, ephemeral(reply));
    const p = parseSlackText(text);
    const error = checkKudos({ giverId: uid, ...p }, store.settings, store.given('slack', uid));
    if (error) return send(res, 200, ephemeral(error));
    const k = store.addKudos({ platform: 'slack', giverId: uid, giverName: f.get('user_name') ?? '', recipients: p.recipients, points: p.points, values: p.values, message: p.message, channel: f.get('channel_id') ?? '' });
    send(res, 200, { response_type: 'in_channel', ...kudosBlocks(k, { valueNames: Object.fromEntries(store.settings.values.map((v) => [v, v])) }) });
    await learnNames([uid, ...p.recipients.map((r) => r.id)]);
    await notifyRecipients(k);
  }
  async function slackInteractive(req, res, raw) {
    let payload;
    try { payload = JSON.parse(new URLSearchParams(raw).get('payload') ?? ''); } catch { return send(res, 400, { error: 'Bad request.' }); }
    if (payload.type !== 'view_submission' || payload.view?.callback_id !== 'kudos') return send(res, 200, {});
    const uid = payload.user?.id;
    const m = readModal(payload.view);
    const error = checkKudos({ giverId: uid, recipients: m.recipients, points: m.points, values: m.values, message: m.message }, store.settings, store.given('slack', uid));
    if (error) {
      const block = /yourself|who the kudos|people/.test(error) ? 'who' : /points/i.test(error) && store.settings.pointsOn ? 'points' : /values/.test(error) ? 'values' : 'what';
      return send(res, 200, { response_action: 'errors', errors: { [block]: error } });
    }
    const k = store.addKudos({ platform: 'slack', giverId: uid, giverName: payload.user?.name ?? '', recipients: m.recipients, points: m.points, values: m.values, message: m.message, channel: m.channelId ?? '' });
    send(res, 200, {});
    await learnNames([uid, ...m.recipients.map((r) => r.id)]);
    const msg = kudosBlocks(k, { valueNames: Object.fromEntries(store.settings.values.map((v) => [v, v])) });
    try { await slack('chat.postMessage', { channel: m.channelId, ...msg }); } catch (e) {
      try { await slack('chat.postMessage', { channel: uid, text: `Your kudos were saved, but Laurels couldn't post them in that channel (${e.code ?? e.message}). In a private channel, add Laurels first: type /invite @Laurels there.` }); } catch { /* nothing more to do */ }
    }
    await notifyRecipients(k);
  }

  // ----- Teams -----
  function teamsMessage(res, raw) {
    let activity;
    try { activity = JSON.parse(raw); } catch { return send(res, 400, { error: 'Bad request.' }); }
    const t = parseTeams(activity);
    const [word, ...rest] = t.text.split(/\s+/);
    const say = (text) => send(res, 200, { type: 'message', text });
    const reply = word ? command('teams', t.giver.id, t.giver.name, word.toLowerCase(), rest.join(' ')) : help();
    if (reply) return say(reply.replace(/`/g, ''));
    const error = checkKudos({ giverId: t.giver.id, recipients: t.recipients, points: t.points, values: t.values, message: t.message }, store.settings, store.given('teams', t.giver.id));
    if (error) return say(error.replace('/kudos', '@Laurels'));
    const k = store.addKudos({ platform: 'teams', giverId: t.giver.id, giverName: t.giver.name, recipients: t.recipients, points: t.points, values: t.values, message: t.message, channel: activity.channelData?.channel?.id ?? '' });
    const tags = k.values.filter((v) => store.settings.values.includes(v)).map((v) => `#${v}`).join(' ');
    return say(`\u{1F3C6} ${kudosLine(k, { bold: (s) => `**${s}**` })}${tags ? `  \n${tags}` : ''}`);
  }

  // ----- the weekly round-up -----
  async function sendDigest({ force = false } = {}) {
    const d = store.settings.digest;
    const day = force ? 'now' : digestDue(now(), d, store.settings.timezone, store.digestSent);
    if (!day || !d.channelId) return { sent: false, reason: d.channelId ? 'Not time yet.' : 'Choose a channel for the round-up in Settings.' };
    const week = store.kudos.filter((k) => now() - Date.parse(k.at) < 7 * DAY);
    const msg = writeDigest(week, { values: store.settings.values, name: (p, id, f) => store.nameOf(p, id, f) });
    if (!force) { store.digestSent = day; store.save(); }
    if (!msg) return { sent: false, reason: 'No kudos this week, so there was nothing to post.' };
    try { await slack('chat.postMessage', { channel: d.channelId, ...msg }); return { sent: true }; } catch (e) { log(`Couldn't post the round-up: ${e.message}`); return { sent: false, reason: e.message }; }
  }
  const timer = schedule ? setInterval(() => sendDigest().catch(log), 10 * 60e3) : null;
  timer?.unref?.();

  // ----- the dashboard -----
  function overview() {
    const month = store.month();
    const inMonth = store.kudos.filter((k) => store.month(Date.parse(k.at)) === month);
    const person = (p, id) => ({ key: store.key(p, id), platform: p, id, name: store.nameOf(p, id) });
    const board = (list) => {
      const m = new Map();
      for (const k of list) {
        const g = m.get(store.key(k.platform, k.giverId)) ?? { ...person(k.platform, k.giverId), received: 0, given: 0, points: 0 };
        g.given += 1; m.set(g.key, g);
        for (const r of k.recipients) { const x = m.get(store.key(k.platform, r.id)) ?? { ...person(k.platform, r.id), received: 0, given: 0, points: 0 }; x.received += 1; x.points += k.points; m.set(x.key, x); }
      }
      return [...m.values()].sort((a, b) => b.received - a.received || b.given - a.given);
    };
    const values = {};
    for (const k of inMonth) for (const v of k.values) if (store.settings.values.includes(v)) values[v] = (values[v] ?? 0) + 1;
    const lastSeen = new Map();
    for (const k of store.kudos) for (const r of k.recipients) { const key = store.key(k.platform, r.id); if (!lastSeen.has(key)) lastSeen.set(key, k.at); }
    const known = Object.values(store.people).filter((p) => !p.bot);
    const quiet = known.filter((p) => { const at = lastSeen.get(store.key(p.platform, p.id)); return !at || now() - Date.parse(at) > 60 * DAY; }).map((p) => ({ name: p.name || p.id, platform: p.platform, lastKudos: lastSeen.get(store.key(p.platform, p.id)) ?? null }));
    return {
      month, count: inMonth.length, points: inMonth.reduce((n, k) => n + k.points * k.recipients.length, 0),
      givers: new Set(inMonth.map((k) => store.key(k.platform, k.giverId))).size,
      recipients: new Set(inMonth.flatMap((k) => k.recipients.map((r) => store.key(k.platform, r.id)))).size,
      values, monthBoard: board(inMonth).slice(0, 20), allBoard: board(store.kudos).slice(0, 50), quiet: quiet.slice(0, 50),
    };
  }
  const named = (k) => ({ ...k, giverName: store.nameOf(k.platform, k.giverId, k.giverName), recipients: k.recipients.map((r) => ({ ...r, name: store.nameOf(k.platform, r.id, r.name) })) });

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-laurels'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set LAURELS_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('admin', version), { secure: trustProxy || req.socket.encrypted }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!isAdmin(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-laurels'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });
    if (!env.LAURELS_PUBLIC_URL && originOf(req) && !LOOPBACK(remoteOf(req)) && store.config.publicUrl !== originOf(req)) { publicUrl = originOf(req); store.config.publicUrl = publicUrl; store.saveConfig(); }
    if (!publicUrl && originOf(req)) publicUrl = originOf(req);

    if (route === '/api/state' && method === 'GET') {
      const s = secrets();
      return send(res, 200, {
        overview: overview(), kudos: store.kudos.slice(0, 200).map(named), settings: store.settings, redemptions: store.redemptions.slice(0, 200).map((r) => ({ ...r, personName: store.nameOf(r.platform, r.personId, r.personName) })),
        connections: { slackToken: Boolean(s.slackToken), slackSigning: Boolean(s.slackSigning), teams: Boolean(s.teamsToken), fromServer: { slack: Boolean(env.LAURELS_SLACK_TOKEN), signing: Boolean(env.LAURELS_SLACK_SIGNING_SECRET), teams: Boolean(env.LAURELS_TEAMS_TOKEN) } },
        urls: { base: publicUrl, commands: `${publicUrl}/slack/commands`, interactive: `${publicUrl}/slack/interactive`, teams: `${publicUrl}/teams/messages` },
        setup: { passwordSet: Boolean(password) },
      });
    }
    if (route === '/api/settings' && method === 'PUT') {
      const b = await readJson(req);
      if (b.secrets) store.setSecrets(b.secrets);
      if (b.settings) store.setSettings(b.settings);
      return send(res, 200, { settings: store.settings });
    }
    if (route === '/api/slack/manifest' && method === 'GET') {
      if (!publicUrl) return send(res, 400, { error: 'Set LAURELS_PUBLIC_URL, or open the dashboard from its public address, first.' });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="laurels-slack-manifest.json"', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(manifest(publicUrl), null, 2));
    }
    if (route === '/api/slack/test' && method === 'POST') {
      try { const r = await slack('auth.test'); return send(res, 200, { ok: true, team: r.team, bot: r.user }); } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
    }
    if (route === '/api/digest/preview' && method === 'GET') {
      const week = store.kudos.filter((k) => now() - Date.parse(k.at) < 7 * DAY);
      return send(res, 200, { digest: writeDigest(week, { values: store.settings.values, name: (p, id, f) => store.nameOf(p, id, f) }) });
    }
    if (route === '/api/digest/send' && method === 'POST') return send(res, 200, await sendDigest({ force: true }));
    if (route === '/api/kudos.csv' && method === 'GET') {
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const rows = [['When', 'From', 'To', 'Points each', 'Values', 'Message', 'Where'].map(q).join(',')];
      for (const k of store.kudos.map(named)) rows.push([k.at, k.giverName, k.recipients.map((r) => r.name).join('; '), k.points, k.values.join(' '), k.message, k.platform].map(q).join(','));
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="kudos-${store.iso().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
      return res.end(`\uFEFF${rows.join('\r\n')}\r\n`);
    }
    if ((m = /^\/api\/kudos\/([a-f0-9]{12})$/.exec(route)) && method === 'DELETE') return store.removeKudos(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That kudos isn\'t here.' });
    if ((m = /^\/api\/redemptions\/([a-f0-9]{12})$/.exec(route)) && method === 'PUT') {
      const r = store.redemptions.find((x) => x.id === m[1]);
      if (!r) return send(res, 404, { error: 'That request isn\'t here.' });
      const b = await readJson(req);
      if (b.status !== undefined) { if (!['requested', 'done', 'declined'].includes(b.status)) throw new InputError('Unknown status.'); r.status = b.status; }
      if (b.note !== undefined) r.note = String(b.note).slice(0, 300);
      store.save();
      return send(res, 200, { redemption: r });
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (req.method === 'POST' && (url.pathname === '/slack/commands' || url.pathname === '/slack/interactive')) {
        const raw = (await readBody(req)).toString('utf8');
        if (!verifySlack({ signingSecret: secrets().slackSigning, timestamp: req.headers['x-slack-request-timestamp'], signature: req.headers['x-slack-signature'], body: raw, now: now() })) return send(res, 401, { error: 'This request isn\'t from Slack.' });
        return await (url.pathname === '/slack/commands' ? slackCommand(req, res, raw) : slackInteractive(req, res, raw));
      }
      if (req.method === 'POST' && url.pathname === '/teams/messages') {
        const raw = await readBody(req);
        if (!verifyTeams({ token: secrets().teamsToken, header: req.headers.authorization, body: raw })) return send(res, 401, { error: 'This request isn\'t from Teams.' });
        return teamsMessage(res, raw.toString('utf8'));
      }
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? 400 : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => clearInterval(timer));
  Object.assign(server, { store, password, sendDigest });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Laurels is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No LAURELS_PASSWORD set, so the dashboard only works from this computer.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
