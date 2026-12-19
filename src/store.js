// Laurels' data, kept in the data folder:
//   config.json    Slack and Teams secrets (readable by its owner only)
//   laurels.json   settings, people's names, kudos, rewards and requests for them
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { monthKey, valueKey } from './kudos.js';

export class InputError extends Error {}
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const id = () => crypto.randomBytes(6).toString('hex');

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

export const DEFAULT_SETTINGS = {
  values: ['teamwork', 'ownership', 'customers', 'craft'],
  requireValue: false,
  pointsOn: true,
  allowance: 100,
  timezone: 'UTC',
  digest: { channelId: '', day: 5, hour: 15 },
  notifyRecipients: true,
  rewards: [],
};

export class Store {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    fs.mkdirSync(dir, { recursive: true });
    this.configFile = path.join(dir, 'config.json');
    this.dataFile = path.join(dir, 'laurels.json');
    this.config = { slack: { token: '', signingSecret: '' }, teams: { token: '' }, publicUrl: '', ...readJson(this.configFile, {}) };
    const d = readJson(this.dataFile, {});
    this.settings = { ...DEFAULT_SETTINGS, ...d.settings, digest: { ...DEFAULT_SETTINGS.digest, ...d.settings?.digest } };
    this.people = d.people ?? {};
    this.kudos = d.kudos ?? [];
    this.redemptions = d.redemptions ?? [];
    this.digestSent = d.digestSent ?? '';
  }
  iso() { return new Date(this.now()).toISOString(); }
  month(ms = this.now()) { return monthKey(ms, this.settings.timezone); }
  saveConfig() { writeJson(this.configFile, this.config, 0o600); }
  save() { writeJson(this.dataFile, { settings: this.settings, people: this.people, kudos: this.kudos, redemptions: this.redemptions, digestSent: this.digestSent }); }

  // ----- settings -----
  setSettings(input = {}) {
    const s = this.settings;
    if (input.values !== undefined) s.values = [...new Set((Array.isArray(input.values) ? input.values : String(input.values).split(/[\s,]+/)).map(valueKey).filter(Boolean))].slice(0, 20);
    if (input.requireValue !== undefined) s.requireValue = Boolean(input.requireValue);
    if (input.pointsOn !== undefined) s.pointsOn = Boolean(input.pointsOn);
    if (input.allowance !== undefined) {
      const n = Number(input.allowance);
      if (!(Number.isInteger(n) && n >= 0 && n <= 10000)) throw new InputError('The monthly allowance should be a whole number of points, up to 10,000.');
      s.allowance = n;
    }
    if (input.timezone !== undefined) {
      try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }); } catch { throw new InputError(`"${input.timezone}" isn't a time zone Laurels knows, like Europe/London.`); }
      s.timezone = input.timezone;
    }
    if (input.digest) {
      const ch = text(input.digest.channelId, 30);
      if (ch && !/^[CGD][A-Z0-9]{6,}$/.test(ch)) throw new InputError('Give the channel\'s ID, which starts with C (in Slack, open the channel\'s details; the ID is at the bottom).');
      const day = Number(input.digest.day ?? s.digest.day);
      const hour = Number(input.digest.hour ?? s.digest.hour);
      if (!(Number.isInteger(day) && day >= 0 && day <= 6 && Number.isInteger(hour) && hour >= 0 && hour <= 23)) throw new InputError('Choose a day and an hour for the round-up.');
      s.digest = { channelId: ch, day, hour };
    }
    if (input.notifyRecipients !== undefined) s.notifyRecipients = Boolean(input.notifyRecipients);
    if (input.rewards !== undefined) {
      if (!Array.isArray(input.rewards) || input.rewards.length > 30) throw new InputError('Add up to 30 rewards.');
      s.rewards = input.rewards.map((r) => {
        const name = text(r.name, 80);
        const points = Number(r.points);
        if (!name) throw new InputError('Give each reward a name.');
        if (!(Number.isInteger(points) && points > 0 && points <= 1000000)) throw new InputError(`Give "${name}" a whole number of points.`);
        return { id: r.id && /^[a-f0-9]{12}$/.test(r.id) ? r.id : id(), name, points, note: text(r.note, 200) };
      });
    }
    this.save();
  }
  /** secrets: an empty string leaves a saved value, null removes it. */
  setSecrets(input = {}) {
    const put = (obj, k, v, re, what) => {
      if (v === null) obj[k] = '';
      else if (typeof v === 'string' && v.trim()) { if (!re.test(v.trim())) throw new InputError(`That doesn't look like ${what}.`); obj[k] = v.trim(); }
    };
    if (input.slack) {
      put(this.config.slack, 'token', input.slack.token, /^xoxb-[\w-]{10,}$/, 'a Slack bot token (it starts with xoxb-)');
      put(this.config.slack, 'signingSecret', input.slack.signingSecret, /^[a-f0-9]{20,64}$/, 'a Slack signing secret');
    }
    if (input.teams) put(this.config.teams, 'token', input.teams.token, /^[A-Za-z0-9+/=]{20,200}$/, 'a Teams security token');
    this.saveConfig();
  }

  // ----- people -----
  key(platform, pid) { return `${platform}:${pid}`; }
  /** Notes a person's name. A name looked up from Slack isn't replaced by a handle from a command. */
  remember(platform, pid, name, { lookedUp = false } = {}) {
    if (!pid) return;
    const k = this.key(platform, pid);
    const p = this.people[k] ?? { platform, id: pid, name: '' };
    if (name && name !== p.name && (lookedUp || !p.fetchedAt)) p.name = text(name, 80);
    this.people[k] = p;
  }
  nameOf(platform, pid, fallback = '') { return this.people[this.key(platform, pid)]?.name || fallback || pid; }

  // ----- kudos -----
  /** Points this person has given this month. */
  given(platform, giverId, month = this.month()) {
    return this.kudos.filter((k) => k.platform === platform && k.giverId === giverId && this.month(Date.parse(k.at)) === month).reduce((n, k) => n + k.points * k.recipients.length, 0);
  }
  received(platform, pid) { return this.kudos.filter((k) => k.platform === platform && k.recipients.some((r) => r.id === pid)).reduce((n, k) => n + k.points, 0); }
  spent(platform, pid) { return this.redemptions.filter((r) => r.platform === platform && r.personId === pid && r.status !== 'declined').reduce((n, r) => n + r.points, 0); }
  balance(platform, pid) { return this.received(platform, pid) - this.spent(platform, pid); }
  addKudos(k) {
    const rec = { id: id(), at: this.iso(), ...k, message: text(k.message, 600), values: (k.values ?? []).map(valueKey).filter(Boolean).slice(0, 10) };
    this.remember(k.platform, k.giverId, k.giverName);
    for (const r of k.recipients) this.remember(k.platform, r.id, r.name);
    this.kudos.unshift(rec);
    this.kudos = this.kudos.slice(0, 50000);
    this.save();
    return rec;
  }
  removeKudos(kid) { const n = this.kudos.length; this.kudos = this.kudos.filter((k) => k.id !== kid); this.save(); return this.kudos.length < n; }

  // ----- rewards -----
  /** Asks for a reward by its number or name. Returns the request or throws a message to show. */
  redeem(platform, pid, name, which) {
    const list = this.settings.rewards;
    if (!list.length) throw new InputError('There are no rewards set up yet.');
    const q = String(which ?? '').trim().toLowerCase();
    const r = /^\d+$/.test(q) ? list[Number(q) - 1] : list.find((x) => x.name.toLowerCase() === q) ?? list.find((x) => x.name.toLowerCase().includes(q) && q.length >= 3);
    if (!r) throw new InputError(`Choose a reward by its number, like /kudos redeem 1. Type /kudos rewards to see them.`);
    const bal = this.balance(platform, pid);
    if (bal < r.points) throw new InputError(`"${r.name}" is ${r.points} points, and you have ${bal}.`);
    const req = { id: id(), at: this.iso(), platform, personId: pid, personName: name, rewardId: r.id, reward: r.name, points: r.points, status: 'requested', note: '' };
    this.remember(platform, pid, name);
    this.redemptions.unshift(req);
    this.save();
    return req;
  }
}
