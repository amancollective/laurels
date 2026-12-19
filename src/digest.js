// The weekly round-up: how many kudos, who was thanked most, which values came
// up, and a few of the week's kudos in full.
import { kudosLine } from './kudos.js';

/** When to post: the configured weekday and hour in the team's time zone, once that day. */
export function digestDue(ms, { day, hour }, timezone, lastSent) {
  let tz = timezone;
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { tz = 'UTC'; }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return weekday === day && Number(parts.hour) >= hour && lastSent !== today ? today : null;
}

const count = (list) => { const m = new Map(); for (const x of list) m.set(x, (m.get(x) ?? 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))); };

/** kudos: the week's kudos, newest first. name(platform, id, fallback) gives display names. */
export function writeDigest(kudos, { values = [], name = (p, id, f) => f || id } = {}) {
  if (!kudos.length) return null;
  const givers = new Set(kudos.map((k) => `${k.platform}:${k.giverId}`));
  const people = count(kudos.flatMap((k) => k.recipients.map((r) => `${k.platform}|${r.id}|${r.name}`)));
  const tags = count(kudos.flatMap((k) => k.values.filter((v) => values.includes(v))));
  const top = people.slice(0, 3).map(([k, n]) => { const [p, id, f] = k.split('|'); return `${name(p, id, f)} (${n})`; });
  const highlights = [...kudos].sort((a, b) => b.message.length - a.message.length).slice(0, 3);
  const lines = [
    `${kudos.length} kudos this week, from ${givers.size} ${givers.size === 1 ? 'person' : 'people'} to ${people.length}.`,
    top.length ? `Thanked most: ${top.join(', ')}.` : '',
    tags.length ? `Values that came up: ${tags.slice(0, 4).map(([v, n]) => `#${v} (${n})`).join(', ')}.` : '',
  ].filter(Boolean);
  const named = (k) => ({ ...k, giverName: name(k.platform, k.giverId, k.giverName), recipients: k.recipients.map((r) => ({ ...r, name: name(k.platform, r.id, r.name) })) });
  const text = `This week's kudos\n${lines.join('\n')}\n\n${highlights.map((k) => `• ${kudosLine(named(k))}`).join('\n')}`;
  const blocks = [
    { type: 'header', text: { type: 'plain_text', text: '\u{1F3C6} This week\u2019s kudos' } },
    { type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } },
    { type: 'section', text: { type: 'mrkdwn', text: highlights.map((k) => `\u2022 ${kudosLine(named(k), { bold: (s) => `*${s}*` })}`).join('\n') } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: 'Thank someone with /kudos @name for what they did.' }] },
  ];
  return { text, blocks };
}
