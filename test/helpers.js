import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'laurels-'));
export const SIGNING = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
export const TEAMS_TOKEN = Buffer.from('teams-shared-secret-for-tests-123').toString('base64');
export const NOW = Date.parse('2027-03-12T16:30:00Z'); // a Friday afternoon

/** A pretend Slack Web API: records calls and knows a few people. */
export async function fakeSlack() {
  const calls = [];
  const users = { U1: 'Priya', U2: 'Sam', U3: 'Jordan', U4: 'Lee' };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const method = req.url.slice(1);
    calls.push({ method, body, auth: req.headers.authorization });
    const out = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== 'Bearer xoxb-test-token-1234') return out({ ok: false, error: 'invalid_auth' });
    if (method === 'users.info') return out({ ok: true, user: { id: body.user, name: users[body.user]?.toLowerCase(), real_name: `${users[body.user]} Real`, profile: { display_name: users[body.user] ?? '' } } });
    if (method === 'chat.postMessage') return body.channel === 'GPRIVATE1' ? out({ ok: false, error: 'not_in_channel' }) : out({ ok: true, ts: '1.2' });
    if (method === 'views.open') return out({ ok: true });
    if (method === 'auth.test') return out({ ok: true, team: 'Acme', user: 'laurels' });
    out({ ok: false, error: 'unknown_method' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export async function start(env = {}, { dataDir = tmpDir(), clock = { t: NOW } } = {}) {
  const server = createServer({ env, dataDir, log: () => {}, now: () => clock.t, schedule: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, headers = {}, raw } = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(method !== 'GET' ? { 'X-Laurels': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return r;
  };
  const json = async (p, o) => (await call(p, o)).json();
  /** Sends a form the way Slack does, signed. */
  const slackPost = (p, fields, { secret = SIGNING, at = clock.t } = {}) => {
    const body = new URLSearchParams(fields).toString();
    const ts = String(Math.floor(at / 1000));
    const sig = `v0=${crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')}`;
    return fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Slack-Request-Timestamp': ts, 'X-Slack-Signature': sig }, body });
  };
  const kudos = (user, text, extra = {}) => slackPost('/slack/commands', { command: '/kudos', user_id: user, user_name: user.toLowerCase(), channel_id: 'CGENERAL1', text, trigger_id: 'trig', ...extra }).then((r) => r.json());
  /** Sends a Teams outgoing webhook message, signed. */
  const teamsPost = (activity, token = TEAMS_TOKEN) => {
    const body = Buffer.from(JSON.stringify(activity));
    const sig = crypto.createHmac('sha256', Buffer.from(token, 'base64')).update(body).digest('base64');
    return fetch(`${base}/teams/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `HMAC ${sig}` }, body });
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));
  return { server, base, call, json, slackPost, kudos, teamsPost, settle, clock, dataDir, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
