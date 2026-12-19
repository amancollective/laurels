import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, fakeSlack, SIGNING, TEAMS_TOKEN, NOW } from './helpers.js';
import { parseSlackText, checkKudos, kudosLine, monthKey } from '../src/kudos.js';
import { manifest, verifySlack, readModal } from '../src/slack.js';
import { parseTeams } from '../src/teams.js';
import { digestDue, writeDigest } from '../src/digest.js';
import { staticFile } from '../server.mjs';

const ENV = (slack) => ({ LAURELS_SLACK_TOKEN: 'xoxb-test-token-1234', LAURELS_SLACK_SIGNING_SECRET: SIGNING, LAURELS_SLACK_API_BASE: slack.base, LAURELS_PUBLIC_URL: 'https://kudos.acme.test' });
const SETTINGS = { pointsOn: true, allowance: 100, values: ['teamwork', 'ownership'], requireValue: false };

test('reading a kudos message', () => {
  const p = parseSlackText('<@U1|priya> <@U2|sam> +10 for the clean release notes in <#C9|eng> #Teamwork #random');
  assert.deepEqual(p.recipients, [{ id: 'U1', name: 'priya' }, { id: 'U2', name: 'sam' }]);
  assert.equal(p.points, 10);
  assert.deepEqual(p.values, ['teamwork', 'random']);
  assert.equal(p.message, 'for the clean release notes in eng');
  assert.equal(parseSlackText('<!here> great work').groups, 1);
  assert.equal(kudosLine({ giverName: 'Jordan', recipients: [{ name: 'Priya' }, { name: 'Sam' }, { name: 'Lee' }], points: 5, message: 'for fixing the build' }), 'Jordan gave Priya, Sam and Lee +5 for fixing the build');
  assert.equal(kudosLine({ giverName: 'Jordan', recipients: [{ name: 'Priya' }], points: 0, message: 'saving my week' }), 'Jordan gave Priya kudos for saving my week');
  assert.equal(monthKey(Date.parse('2027-03-31T20:00:00Z'), 'Asia/Tokyo'), '2027-04');
});

test('the rules for giving', () => {
  const ok = { giverId: 'U3', recipients: [{ id: 'U1' }], points: 10, values: [], message: 'for the release notes' };
  assert.equal(checkKudos(ok, SETTINGS, 0), '');
  assert.match(checkKudos({ ...ok, recipients: [] }, SETTINGS), /Say who/);
  assert.match(checkKudos({ ...ok, recipients: [{ id: 'U3' }] }, SETTINGS), /yourself/);
  assert.match(checkKudos({ ...ok, message: '' }, SETTINGS), /what they did/);
  assert.match(checkKudos({ ...ok, groups: 1 }, SETTINGS), /not groups/);
  assert.match(checkKudos(ok, SETTINGS, 95), /10 points, and you have 5 left/);
  assert.match(checkKudos({ ...ok, recipients: [{ id: 'U1' }, { id: 'U2' }] }, SETTINGS, 85), /20 points, and you have 15 left/);
  assert.match(checkKudos(ok, { ...SETTINGS, pointsOn: false }), /Points are turned off/);
  assert.equal(checkKudos({ ...ok, points: 0 }, { ...SETTINGS, pointsOn: false }), '');
  assert.match(checkKudos(ok, { ...SETTINGS, requireValue: true }), /#teamwork or #ownership/);
  assert.equal(checkKudos({ ...ok, values: ['ownership'] }, { ...SETTINGS, requireValue: true }), '');
});

test('the Slack manifest and signatures', () => {
  const m = manifest('https://kudos.acme.test/');
  assert.equal(m.features.slash_commands[0].url, 'https://kudos.acme.test/slack/commands');
  assert.equal(m.features.slash_commands[0].should_escape, true);
  assert.equal(m.settings.interactivity.request_url, 'https://kudos.acme.test/slack/interactive');
  assert.deepEqual(m.oauth_config.scopes.bot, ['commands', 'chat:write', 'chat:write.public', 'users:read', 'im:write']);
  assert.equal(verifySlack({ signingSecret: SIGNING, timestamp: '1', signature: 'v0=x', body: '', now: 1000 }), false);
  assert.deepEqual(readModal({ private_metadata: '{"channelId":"C1"}', state: { values: { who: { who: { selected_users: ['U1'] } }, what: { what: { value: ' for  the docs ' } }, points: { points: { value: '5' } } } } }), { recipients: [{ id: 'U1', name: '' }], message: 'for the docs', values: [], points: 5, channelId: 'C1' });
});

test('/kudos in Slack: give, check, top, me, and names from Slack', async () => {
  const slack = await fakeSlack();
  const app = await start(ENV(slack));
  try {
    const r = await app.kudos('U3', '<@U1|priya> <@U2|sam> +10 for the clean release notes #teamwork');
    assert.equal(r.response_type, 'in_channel');
    assert.match(r.blocks[0].text.text, /<@U3> gave <@U1> and <@U2> \+10 for the clean release notes/);
    assert.equal(r.blocks[1].elements[0].text, '#teamwork');
    await app.settle();
    // Names come from Slack, and each person hears about it.
    const dms = slack.calls.filter((c) => c.method === 'chat.postMessage');
    assert.deepEqual(dms.map((c) => c.body.channel), ['U1', 'U2']);
    assert.match(dms[0].body.text, /^Jordan gave you \+10 for the clean release notes\. You have 10 points\.$/);
    // The allowance holds: 20 given, 80 left.
    assert.match((await app.kudos('U3', '<@U4|lee> +90 for the review')).text, /90 points, and you have 80 left/);
    assert.match((await app.kudos('U3', '<@U3|jordan> for being me')).text, /yourself/);
    assert.match((await app.kudos('U3', 'help')).text, /\/kudos @name for what they did/);
    assert.match((await app.kudos('U1', 'me')).text, /You've had 1 kudos this month and 1 in all\. You have 10 points, and 100 left to give/);
    assert.match((await app.kudos('U1', 'top')).text, /1\. Priya: 1\n2\. Sam: 1/);
    // A bad signature, or an old one, is refused.
    assert.equal((await app.slackPost('/slack/commands', { text: 'hi', user_id: 'U1' }, { secret: 'wrong'.padEnd(32, '0') })).status, 401);
    assert.equal((await app.slackPost('/slack/commands', { text: 'hi', user_id: 'U1' }, { at: NOW - 10 * 60e3 })).status, 401);
  } finally { await app.close(); await slack.close(); }
});

test('the kudos form in Slack', async () => {
  const slack = await fakeSlack();
  const app = await start(ENV(slack));
  try {
    assert.deepEqual(await app.kudos('U3', ''), {});
    const open = slack.calls.find((c) => c.method === 'views.open');
    assert.equal(open.body.trigger_id, 'trig');
    assert.deepEqual(open.body.view.blocks.map((b) => b.block_id), ['who', 'what', 'values', 'points']);
    const submit = (values, channel = 'CGENERAL1') => app.slackPost('/slack/interactive', { payload: JSON.stringify({ type: 'view_submission', user: { id: 'U3', name: 'jordan' }, view: { callback_id: 'kudos', private_metadata: JSON.stringify({ channelId: channel }), state: { values } } }) }).then((r) => r.json());
    const bad = await submit({ who: { who: { selected_users: ['U3'] } }, what: { what: { value: 'for me' } } });
    assert.deepEqual(Object.keys(bad.errors), ['who']);
    assert.deepEqual(await submit({ who: { who: { selected_users: ['U1'] } }, what: { what: { value: 'for covering my customer call' } }, values: { values: { selected_options: [{ value: 'ownership' }] } }, points: { points: { value: '15' } } }), {});
    await app.settle();
    const post = slack.calls.find((c) => c.method === 'chat.postMessage' && c.body.channel === 'CGENERAL1');
    assert.match(post.body.blocks[0].text.text, /<@U3> gave <@U1> \+15 for covering my customer call/);
    // In a private channel Laurels isn't in, the giver is told how to fix it.
    await submit({ who: { who: { selected_users: ['U2'] } }, what: { what: { value: 'for the docs' } } }, 'GPRIVATE1');
    await app.settle();
    assert.match(slack.calls.filter((c) => c.body.channel === 'U3').at(-1).body.text, /\/invite @Laurels/);
  } finally { await app.close(); await slack.close(); }
});

test('kudos from Teams, with its signature', async () => {
  const app = await start({ LAURELS_TEAMS_TOKEN: TEAMS_TOKEN });
  try {
    const activity = (text, mentions) => ({ type: 'message', text, from: { id: '29:priya', name: 'Priya Shah' }, recipient: { id: '28:laurels', name: 'Laurels' }, entities: [{ type: 'mention', mentioned: { id: '28:laurels', name: 'Laurels' }, text: '<at>Laurels</at>' }, ...mentions.map(([id, name]) => ({ type: 'mention', mentioned: { id, name }, text: `<at>${name}</at>` }))], channelData: { channel: { id: '19:abc' } } });
    const p = parseTeams(activity('<at>Laurels</at> <at>Sam Lee</at> +5 for fixing the build&nbsp;#teamwork', [['29:sam', 'Sam Lee']]));
    assert.deepEqual(p.recipients, [{ id: '29:sam', name: 'Sam Lee' }]);
    assert.equal(p.points, 5);
    assert.equal(p.message, 'for fixing the build');
    const r = await (await app.teamsPost(activity('<at>Laurels</at> <at>Sam Lee</at> +5 for fixing the build #teamwork', [['29:sam', 'Sam Lee']]))).json();
    assert.equal(r.type, 'message');
    assert.match(r.text, /\*\*Priya Shah\*\* gave \*\*Sam Lee\*\* \+5 for fixing the build/);
    assert.match((await (await app.teamsPost(activity('<at>Laurels</at> me', []))).json()).text, /0 kudos this month/);
    assert.equal((await app.teamsPost(activity('<at>Laurels</at> hi', []), Buffer.from('wrong-secret-wrong-secret').toString('base64'))).status, 401);
  } finally { await app.close(); }
});

test('rewards, the round-up and the dashboard', async () => {
  const slack = await fakeSlack();
  const app = await start(ENV(slack));
  try {
    await app.call('/api/settings', { method: 'PUT', body: { settings: { rewards: [{ name: 'Lunch on us', points: 25 }, { name: 'Extra day off', points: 500 }], digest: { channelId: 'CKUDOS123', day: 5, hour: 15 }, timezone: 'UTC' } } });
    for (const [from, text] of [['U3', '<@U1|priya> +20 for the release notes #teamwork'], ['U2', '<@U1|priya> +10 for pairing on the outage #ownership'], ['U1', '<@U4|lee> for the design review that saved us a week']]) await app.kudos(from, text);
    await app.settle();
    assert.match((await app.kudos('U1', 'rewards')).text, /1\. Lunch on us: 25 points/);
    assert.match((await app.kudos('U1', 'redeem 2')).text, /500 points, and you have 30/);
    assert.match((await app.kudos('U1', 'redeem 1')).text, /Asked for "Lunch on us"/);
    assert.match((await app.kudos('U1', 'me')).text, /You have 5 points/);
    // The round-up goes out once, on Friday after 3pm.
    assert.deepEqual(await app.server.sendDigest(), { sent: true });
    assert.equal((await app.server.sendDigest()).sent, false);
    const digest = slack.calls.filter((c) => c.body.channel === 'CKUDOS123').at(-1).body;
    assert.match(digest.text, /^This week's kudos\n3 kudos this week, from 3 people to 2\.\nThanked most: Priya \(2\), Lee \(1\)\.\nValues that came up: #ownership \(1\), #teamwork \(1\)\./);
    // The dashboard.
    const s = await app.json('/api/state');
    assert.equal(s.overview.count, 3);
    assert.equal(s.overview.points, 30);
    assert.equal(s.overview.monthBoard[0].name, 'Priya');
    assert.deepEqual(s.overview.values, { teamwork: 1, ownership: 1 });
    assert.equal(s.connections.slackToken, true);
    assert.equal(JSON.stringify(s).includes('xoxb-'), false);
    assert.equal(s.urls.commands, 'https://kudos.acme.test/slack/commands');
    assert.equal(s.redemptions[0].reward, 'Lunch on us');
    assert.equal((await app.json(`/api/redemptions/${s.redemptions[0].id}`, { method: 'PUT', body: { status: 'done' } })).redemption.status, 'done');
    const csv = await (await app.call('/api/kudos.csv')).text();
    assert.match(csv, /"Jordan","Priya","20","teamwork","for the release notes","slack"/);
    const man = await (await app.call('/api/slack/manifest')).json();
    assert.equal(man.features.slash_commands[0].url, 'https://kudos.acme.test/slack/commands');
    assert.deepEqual(await app.json('/api/slack/test', { method: 'POST' }), { ok: true, team: 'Acme', bot: 'laurels' });
    // Removing a kudos gives back the points it used.
    assert.equal((await app.call(`/api/kudos/${s.kudos.at(-1).id}`, { method: 'DELETE' })).status, 200);
    assert.match((await app.kudos('U3', 'me')).text, /100 left to give/);
    // Settings are checked.
    assert.equal((await app.call('/api/settings', { method: 'PUT', body: { settings: { timezone: 'Mars/Base' } } })).status, 400);
    assert.equal((await app.call('/api/settings', { method: 'PUT', body: { secrets: { slack: { token: 'nope' } } } })).status, 400);
    assert.equal((await app.call('/api/settings', { method: 'PUT', body: { secrets: { teams: { token: TEAMS_TOKEN } } } })).status, 200);
    assert.equal(fs.statSync(path.join(app.dataDir, 'config.json')).mode & 0o077, 0);
    assert.equal((await app.json('/api/state')).connections.teams, true);
  } finally { await app.close(); await slack.close(); }
});

test('round-up timing and wording', () => {
  assert.equal(digestDue(Date.parse('2027-03-12T14:59:00Z'), { day: 5, hour: 15 }, 'UTC', ''), null);
  assert.equal(digestDue(Date.parse('2027-03-12T15:00:00Z'), { day: 5, hour: 15 }, 'UTC', ''), '2027-03-12');
  assert.equal(digestDue(Date.parse('2027-03-12T18:00:00Z'), { day: 5, hour: 15 }, 'UTC', '2027-03-12'), null);
  assert.equal(digestDue(Date.parse('2027-03-12T23:30:00Z'), { day: 5, hour: 15 }, 'Asia/Tokyo', ''), null);
  assert.equal(writeDigest([]), null);
});

test('the dashboard needs a password away from this computer', async () => {
  const app = await start({ LAURELS_PASSWORD: 'correct horse', LAURELS_TRUST_PROXY: '1' });
  try {
    const away = { 'X-Forwarded-For': '203.0.113.9' };
    assert.equal((await app.call('/api/state', { headers: away })).status, 401);
    assert.equal((await app.call('/api/login', { method: 'POST', headers: away, body: { password: 'correct horse' } })).status, 200);
    assert.equal((await app.call('/api/state', { headers: away })).status, 200);
    // Without a signing secret, Slack requests are refused.
    assert.equal((await app.slackPost('/slack/commands', { text: 'hi' })).status, 401);
  } finally { await app.close(); }
  assert.equal(staticFile('/data/config.json'), null);
  assert.equal(staticFile('/app/../server.mjs'), null);
});
