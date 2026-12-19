// Everything Slack: checking that requests really come from Slack, the app
// manifest you create the app from, the messages Laurels posts, and calls to
// Slack's Web API with your bot token.
import crypto from 'node:crypto';
import { kudosLine } from './kudos.js';

export class SlackError extends Error {}

/** True if a request carries Slack's signature for this body, made in the last five minutes. */
export function verifySlack({ signingSecret, timestamp, signature, body, now = Date.now() }) {
  if (!signingSecret || !timestamp || !signature) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const want = `v0=${crypto.createHmac('sha256', signingSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
  const a = Buffer.from(want);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The manifest to paste into Slack when you create the app. */
export function manifest(publicUrl, { name = 'Laurels' } = {}) {
  const base = String(publicUrl).replace(/\/+$/, '');
  return {
    display_information: { name, description: 'Give your teammates kudos, in public.', background_color: '#2B1D04', long_description: 'Laurels lets your team thank each other in Slack with /kudos. Kudos can be tagged with your company values and carry small points that people can turn into rewards. Laurels posts a weekly round-up and keeps a dashboard for the team. It is open source and runs on your own server.' },
    features: {
      bot_user: { display_name: name, always_online: true },
      slash_commands: [{ command: '/kudos', url: `${base}/slack/commands`, description: 'Thank a teammate in public', usage_hint: '@person +10 for what they did #value', should_escape: true }],
    },
    oauth_config: { scopes: { bot: ['commands', 'chat:write', 'chat:write.public', 'users:read', 'im:write'] } },
    settings: { interactivity: { is_enabled: true, request_url: `${base}/slack/interactive` }, org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  };
}

const mrkdwn = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The message Laurels posts for a kudos. */
export function kudosBlocks(k, { valueNames = {} } = {}) {
  const tags = k.values.filter((v) => valueNames[v]).map((v) => `#${v}`);
  const who = (r) => (r.id && r.platform !== 'teams' ? `<@${r.id}>` : `*${mrkdwn(r.name)}*`);
  const line = kudosLine({ ...k, giverName: who({ id: k.giverId, name: k.giverName }), recipients: k.recipients.map((r) => ({ ...r, name: who(r) })), message: mrkdwn(k.message) });
  return {
    text: kudosLine(k),
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `\u{1F3C6} ${line}` } },
      ...(tags.length ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: tags.join('  ') }] }] : []),
    ],
  };
}

/** The kudos form, opened by /kudos on its own. */
export function kudosModal({ channelId, settings }) {
  const blocks = [
    { type: 'input', block_id: 'who', label: { type: 'plain_text', text: 'Who are the kudos for?' }, element: { type: 'multi_users_select', action_id: 'who', max_selected_items: 10, placeholder: { type: 'plain_text', text: 'Choose people' } } },
    { type: 'input', block_id: 'what', label: { type: 'plain_text', text: 'What did they do?' }, element: { type: 'plain_text_input', action_id: 'what', multiline: true, max_length: 500, placeholder: { type: 'plain_text', text: 'for covering my customer call when I was out' } } },
  ];
  if (settings.values.length) blocks.push({ type: 'input', block_id: 'values', optional: !settings.requireValue, label: { type: 'plain_text', text: 'Company values' }, element: { type: 'multi_static_select', action_id: 'values', options: settings.values.slice(0, 100).map((v) => ({ text: { type: 'plain_text', text: `#${v}` }, value: v })) } });
  if (settings.pointsOn) blocks.push({ type: 'input', block_id: 'points', optional: true, label: { type: 'plain_text', text: 'Points for each person' }, hint: { type: 'plain_text', text: `You can give up to ${settings.allowance} points a month.` }, element: { type: 'number_input', action_id: 'points', is_decimal_allowed: false, min_value: '0', max_value: String(settings.allowance) } });
  return { type: 'modal', callback_id: 'kudos', private_metadata: JSON.stringify({ channelId }), title: { type: 'plain_text', text: 'Give kudos' }, submit: { type: 'plain_text', text: 'Post' }, close: { type: 'plain_text', text: 'Cancel' }, blocks };
}

/** Reads the kudos form's answers. */
export function readModal(view) {
  const v = view.state?.values ?? {};
  return {
    recipients: (v.who?.who?.selected_users ?? []).map((id) => ({ id, name: '' })),
    message: String(v.what?.what?.value ?? '').replace(/\s+/g, ' ').trim(),
    values: (v.values?.values?.selected_options ?? []).map((o) => o.value),
    points: Number(v.points?.points?.value ?? 0) || 0,
    channelId: (() => { try { return JSON.parse(view.private_metadata || '{}').channelId; } catch { return null; } })(),
  };
}

/** Calls Slack's Web API with the bot token. base is for the tests. */
export function slackApi(token, { fetch: doFetch = fetch, base = 'https://slack.com/api' } = {}) {
  return async (method, body = {}) => {
    if (!token) throw new SlackError('Add the Slack bot token in Settings first.');
    let res;
    try { res = await doFetch(`${base}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(15e3) }); } catch (e) { throw new SlackError(`Couldn't reach Slack: ${e.message}`); }
    const j = await res.json().catch(() => ({}));
    if (!j.ok) { const e = new SlackError(`Slack said: ${j.error ?? `HTTP ${res.status}`}`); e.code = j.error; throw e; }
    return j;
  };
}
