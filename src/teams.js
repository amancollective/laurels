// Kudos from Microsoft Teams, through an outgoing webhook: a team owner adds it
// to a team, and people write "@Laurels @Sam +10 for fixing the build" in a channel.
// Teams signs each request with the security token it shows when the webhook is made.
import crypto from 'node:crypto';
import { readRest } from './kudos.js';

/** True if the request carries a valid signature for this body. token is the base64 security token. */
export function verifyTeams({ token, header, body }) {
  if (!token || !header) return false;
  const m = /^HMAC\s+(\S+)$/.exec(String(header));
  if (!m) return false;
  let key;
  try { key = Buffer.from(token, 'base64'); } catch { return false; }
  const want = crypto.createHmac('sha256', key).update(body).digest();
  const got = Buffer.from(m[1], 'base64');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Reads a Teams message: who sent it, who it mentions (not counting Laurels itself) and the rest. */
export function parseTeams(activity) {
  const botId = activity.recipient?.id;
  const recipients = [];
  for (const e of activity.entities ?? []) {
    if (e.type !== 'mention' || !e.mentioned?.id || e.mentioned.id === botId) continue;
    if (!recipients.some((r) => r.id === e.mentioned.id)) recipients.push({ id: e.mentioned.id, name: e.mentioned.name ?? '' });
  }
  // The first mention is Laurels itself; the others become @names in the text.
  let text = String(activity.text ?? '');
  let first = true;
  text = text.replace(/<at>([^<]*)<\/at>/g, (m, name) => { if (first) { first = false; return ''; } return `@${name.replace(/\s+/g, '')}`; });
  text = decode(text.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return { giver: { id: activity.from?.id ?? '', name: activity.from?.name ?? '' }, recipients, text, ...readRest(text) };
}
