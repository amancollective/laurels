// Reads a kudos message and checks it against the rules.
//
//   /kudos @Priya @Sam +10 for rewriting the onboarding doc #teamwork
//
// Slack sends mentions as <@U123|priya>; Laurels turns the rest into the message.
// Runs on the server and in the browser.

export const MAX_RECIPIENTS = 10;

/** Tidies a value name: "#Customer-First" -> "customer-first". */
export const valueKey = (v) => String(v ?? '').replace(/^#/, '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/**
 * Reads Slack's escaped text. Returns {recipients: [{id, name}], points, values, message, groups}.
 * groups counts @team or @here style mentions, which Laurels doesn't accept.
 */
export function parseSlackText(text) {
  let s = String(text ?? '');
  const recipients = [];
  s = s.replace(/<@([UW][A-Z0-9]+)(?:\|([^>]*))?>/g, (m, id, name) => {
    if (!recipients.some((r) => r.id === id)) recipients.push({ id, name: name || '' });
    return `@${name || id}`;
  });
  let groups = 0;
  s = s.replace(/<!(?:subteam\^[A-Z0-9]+|here|channel|everyone)(?:\|([^>]*))?>/g, () => { groups++; return ''; });
  s = s.replace(/<#[A-Z0-9]+(?:\|([^>]*))?>/g, (m, name) => name || 'the channel');
  s = s.replace(/<(https?:[^|>]+)(?:\|([^>]*))?>/g, (m, url, label) => label || url);
  return { ...readRest(s), recipients, groups };
}

/** The points, values and message in what's left once the mentions are known. */
export function readRest(s) {
  let points = 0;
  let rest = String(s).replace(/(^|\s)\+(\d{1,4})(?=\s|$)/, (m, pre, n) => { points = Number(n); return pre; });
  const values = [];
  rest.replace(/(^|\s)#([A-Za-z][\w-]{1,39})/g, (m, pre, v) => { const k = valueKey(v); if (!values.includes(k)) values.push(k); return m; });
  // The message is what they wrote, minus the leading mentions and "for".
  const message = rest.replace(/^(\s*@\S+)+/, '').replace(/\s+/g, ' ').trim().replace(/(\s+#[A-Za-z][\w-]*)+\s*$/, '').replace(/^(for|thanks for|thank you for)\s+/i, (m) => m.toLowerCase()).slice(0, 600);
  return { points, values, message };
}

/** The month a date falls in, in a time zone: "2027-03". */
export function monthKey(ms, timezone = 'UTC') {
  let tz = timezone;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); } catch { tz = 'UTC'; }
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).format(new Date(ms)).slice(0, 7);
}

/**
 * Checks a kudos before it's saved. settings: {pointsOn, allowance, values, requireValue}.
 * given: points this giver has already given this month. Returns an error message, or ''.
 */
export function checkKudos({ giverId, recipients, points, values, message, groups = 0 }, settings, given = 0) {
  if (groups) return 'Kudos are for people, not groups. Mention each person, like @Priya @Sam.';
  if (!recipients.length) return 'Say who the kudos are for, like /kudos @Priya for the clean release notes.';
  if (recipients.some((r) => r.id === giverId)) return 'You can\'t give kudos to yourself, but it\'s nice that you\'re proud of your work.';
  if (recipients.length > MAX_RECIPIENTS) return `Kudos can go to up to ${MAX_RECIPIENTS} people at once.`;
  if (String(message).replace(/[@#+]\S+/g, '').replace(/^for\s+/i, '').trim().length < 3) return 'Say what they did, like "for covering my customer call".';
  if (points) {
    if (!settings.pointsOn) return 'Points are turned off here. Leave out the +number.';
    const total = points * recipients.length;
    const left = Math.max(0, settings.allowance - given);
    if (total > left) return `That's ${total} points, and you have ${left} left to give this month.`;
  }
  if (settings.requireValue && settings.values?.length && !values.some((v) => settings.values.includes(v))) return `Add one of the company values, like ${settings.values.slice(0, 3).map((v) => `#${v}`).join(' or ')}.`;
  return '';
}

const names = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** One line for a kudos: "Priya gave Sam +10 for rewriting the onboarding doc". */
export function kudosLine(k, { bold = (s) => s } = {}) {
  const to = names(k.recipients.map((r) => bold(r.name || 'someone')));
  const msg = k.message ? ` ${/^(for|thanks|thank)\b/i.test(k.message) ? '' : 'for '}${k.message}` : '';
  return `${bold(k.giverName || 'Someone')} gave ${to}${k.points ? ` +${k.points}` : ' kudos'}${msg}`;
}
