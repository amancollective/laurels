// The Laurels dashboard. On the project's website (or with #demo) it runs as a demo
// with a made-up team, and nothing is saved.
(() => {
  const $ = (id) => document.getElementById(id);
  const ROOT = new URL('../', location.href);
  const DEMO = location.hash === '#demo' || location.hostname.endsWith('github.io');
  let state = null;
  let rewardRows = [];

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  }
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3800); }
  const field = (f, n) => f.elements.namedItem(n);
  const when = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const names = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

  async function api(path, { method = 'GET', body } = {}) {
    if (DEMO) return demoApi(path, method, body);
    const res = await fetch(new URL(`api${path}`, ROOT), { method, headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'X-Laurels': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden = true;
    try { await api('/login', { method: 'POST', body: { password: $('login-password').value } }); $('login-password').value = ''; await load(); } catch (err) { $('login-error').textContent = err.message; $('login-error').hidden = false; }
  });
  $('logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

  async function load() {
    try { state = await api('/state'); } catch (e) {
      if (e.status === 401) {
        $('dash').hidden = true; $('login').hidden = false;
        if (e.data?.passwordSet === false) $('login-lead').textContent = 'The dashboard only opens on the computer running Laurels until LAURELS_PASSWORD is set.';
        return;
      }
      return toast(e.message);
    }
    $('login').hidden = true; $('dash').hidden = false;
    $('demo-note').hidden = !DEMO;
    $('logout').hidden = DEMO || !state.setup.passwordSet;
    $('setup-note').hidden = DEMO || (state.connections.slackToken && state.connections.slackSigning) || state.connections.teams;
    renderOverview(); renderFeed(); renderRewards(); renderSettings();
    showTab();
  }
  const TABS = ['overview', 'kudos', 'rewards', 'settings'];
  function showTab() {
    const t = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
    for (const x of TABS) $(x).hidden = x !== t;
    for (const a of document.querySelectorAll('#tabs a')) a.classList.toggle('on', a.dataset.tab === t);
  }
  addEventListener('hashchange', () => state && showTab());

  function renderOverview() {
    const o = state.overview;
    const month = new Date(`${o.month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    $('ov-title').textContent = month;
    $('ov-lead').textContent = o.count ? `${o.count} kudos so far this month.` : 'No kudos yet this month. Try /kudos @name for what they did in Slack.';
    $('st-kudos').textContent = o.count; $('st-givers').textContent = o.givers; $('st-recipients').textContent = o.recipients; $('st-points').textContent = o.points;
    $('board').replaceChildren(...o.monthBoard.slice(0, 8).map((p) => el('li', {}, p.name, el('span', { text: `${p.received} kudos${p.points ? `, ${p.points} points` : ''}` }))));
    if (!o.monthBoard.length) $('board').replaceChildren(el('li', { class: 'mute', text: 'Nobody yet this month.' }));
    const max = Math.max(1, ...Object.values(o.values));
    $('values').replaceChildren(...state.settings.values.map((v) => el('div', { class: 'bar' }, el('span', { text: `#${v}` }), el('span', { class: 'track' }, (() => { const s = el('span'); s.style.width = `${((o.values[v] ?? 0) / max) * 100}%`; return s; })()), el('b', { text: String(o.values[v] ?? 0) }))));
    if (!state.settings.values.length) $('values').replaceChildren(el('p', { class: 'mute', text: 'No company values set. Add them in Settings.' }));
    $('quiet-list').textContent = o.quiet.length ? o.quiet.map((p) => p.name).join(', ') : 'Everyone has been thanked recently.';
  }

  function renderFeed() {
    $('csv').href = DEMO ? '#kudos' : new URL('api/kudos.csv', ROOT).href;
    $('feed').replaceChildren(...state.kudos.map((k) => el('article', { class: 'card k' },
      el('div', { class: 'line' }, el('b', { text: k.giverName }), ' to ', el('b', { text: names(k.recipients.map((r) => r.name)) }), k.message ? ` ${/^(for|thanks|thank)\b/i.test(k.message) ? '' : 'for '}${k.message}` : ''),
      el('span', { class: 'pts', text: k.points ? `+${k.points}` : '' }),
      el('div', { class: 'meta' }, `${when(k.at)} · ${k.platform === 'teams' ? 'Teams' : 'Slack'}`, k.values.length ? el('span', { class: 'tags', text: ` · ${k.values.map((v) => `#${v}`).join(' ')}` }) : ''),
      el('button', { class: 'btn small danger', type: 'button', onclick: async () => { if (!confirm('Remove this kudos from Laurels? Its points go back to the giver. The Slack message stays.')) return; await api(`/kudos/${k.id}`, { method: 'DELETE' }); load(); } }, 'Remove'))));
    if (!state.kudos.length) $('feed').append(el('p', { class: 'card mute', text: 'No kudos yet.' }));
  }

  function renderRewards() {
    rewardRows = state.settings.rewards.map((r) => ({ ...r }));
    drawRewards();
    const open = state.redemptions.filter((r) => r.status === 'requested');
    $('requests').hidden = !open.length;
    $('requests').textContent = String(open.length);
    $('redemptions').replaceChildren(...state.redemptions.map((r) => el('div', { class: 'red' },
      el('div', {}, el('b', { text: r.personName || r.personId }), ` asked for ${r.reward} (${r.points} points)`),
      el('div', { class: 'mute', text: `${when(r.at)} · ${r.status === 'requested' ? 'Waiting' : r.status === 'done' ? 'Given' : 'Declined, points returned'}` }),
      r.status === 'requested' ? el('div', { class: 'row' },
        el('button', { class: 'btn small primary', type: 'button', onclick: () => setStatus(r, 'done') }, 'Mark as given'),
        el('button', { class: 'btn small', type: 'button', onclick: () => setStatus(r, 'declined') }, 'Decline')) : null)));
    if (!state.redemptions.length) $('redemptions').append(el('p', { class: 'mute', text: 'People ask with /kudos redeem in Slack. Requests show up here.' }));
  }
  async function setStatus(r, status) { await api(`/redemptions/${r.id}`, { method: 'PUT', body: { status } }); load(); }
  function drawRewards() {
    $('reward-rows').replaceChildren(...rewardRows.map((r, i) => el('div', { class: 'reward' },
      el('input', { value: r.name, placeholder: 'Lunch on us', 'aria-label': 'Reward', oninput: (e) => { r.name = e.target.value; } }),
      el('input', { value: r.points ?? '', type: 'number', min: '1', placeholder: 'Points', 'aria-label': 'Points', oninput: (e) => { r.points = Number(e.target.value); } }),
      el('button', { class: 'btn small danger', type: 'button', onclick: () => { rewardRows.splice(i, 1); drawRewards(); } }, 'Remove'))));
    if (!rewardRows.length) $('reward-rows').append(el('p', { class: 'mute', text: 'No rewards yet. Add a few, like a team lunch or an extra day off.' }));
  }
  $('add-reward').addEventListener('click', () => { rewardRows.push({ name: '', points: '' }); drawRewards(); });
  $('rewards-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('rewards-error').hidden = true;
    try { await api('/settings', { method: 'PUT', body: { settings: { rewards: rewardRows } } }); toast('Rewards saved.'); load(); } catch (err) { $('rewards-error').textContent = err.message; $('rewards-error').hidden = false; }
  });

  function renderSettings() {
    const s = state.settings;
    const f = $('settings-form');
    field(f, 'values').value = s.values.join(' ');
    field(f, 'requireValue').checked = s.requireValue;
    field(f, 'pointsOn').checked = s.pointsOn;
    field(f, 'allowance').value = s.allowance;
    field(f, 'notifyRecipients').checked = s.notifyRecipients;
    field(f, 'timezone').value = s.timezone;
    field(f, 'channelId').value = s.digest.channelId;
    $('hour').replaceChildren(...Array.from({ length: 24 }, (_, h) => el('option', { value: String(h), text: `${String(h).padStart(2, '0')}:00` })));
    field(f, 'day').value = String(s.digest.day);
    field(f, 'hour').value = String(s.digest.hour);
    $('base-url').textContent = state.urls.base || '(open this page from its public address first)';
    $('manifest').href = DEMO ? '#settings' : new URL('api/slack/manifest', ROOT).href;
    $('teams-url').textContent = state.urls.teams;
    const c = state.connections;
    $('slack-state').textContent = c.slackToken && c.slackSigning ? `Both are saved${c.fromServer.slack ? ' (set on the server)' : ''}.` : c.slackToken ? 'The token is saved; add the signing secret too.' : 'Not connected yet.';
    $('teams-state').textContent = c.teams ? 'A security token is saved.' : 'Not connected.';
  }
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('settings-error').hidden = true;
    const body = { values: field(f, 'values').value, requireValue: field(f, 'requireValue').checked, pointsOn: field(f, 'pointsOn').checked, allowance: Number(field(f, 'allowance').value), notifyRecipients: field(f, 'notifyRecipients').checked, timezone: field(f, 'timezone').value.trim() || 'UTC', digest: { channelId: field(f, 'channelId').value.trim(), day: Number(field(f, 'day').value), hour: Number(field(f, 'hour').value) } };
    try { await api('/settings', { method: 'PUT', body: { settings: body } }); toast('Saved.'); load(); } catch (err) { $('settings-error').textContent = err.message; $('settings-error').hidden = false; }
  });
  $('slack-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/settings', { method: 'PUT', body: { secrets: { slack: { token: field(e.target, 'token').value, signingSecret: field(e.target, 'signingSecret').value } } } }); e.target.reset(); toast('Saved.'); load(); } catch (err) { toast(err.message); }
  });
  $('teams-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/settings', { method: 'PUT', body: { secrets: { teams: { token: field(e.target, 'token').value } } } }); e.target.reset(); toast('Saved.'); load(); } catch (err) { toast(err.message); }
  });
  $('slack-test').addEventListener('click', async () => { const r = await api('/slack/test', { method: 'POST' }); toast(r.ok ? `Connected to ${r.team}.` : r.error); });
  $('digest-preview').addEventListener('click', async () => { const r = await api('/digest/preview'); $('digest-out').textContent = r.digest?.text ?? 'No kudos in the last week, so there\'s no round-up to post.'; $('digest-out').hidden = false; });
  $('digest-send').addEventListener('click', async () => { if (!confirm('Post this week\'s round-up in the Slack channel now?')) return; const r = await api('/digest/send', { method: 'POST' }); toast(r.sent ? 'Posted.' : r.reason); });

  // ---------- demo ----------
  let demo = null;
  function demoState() {
    const people = [['Priya', 'U1'], ['Sam', 'U2'], ['Jordan', 'U3'], ['Lee', 'U4'], ['Maya', 'U5'], ['Alex', 'U6']];
    const n = (i) => ({ id: people[i][1], name: people[i][0] });
    const list = [[0, [1], 10, 'for rewriting the onboarding doc', ['craft']], [2, [3], 5, 'for jumping on the support queue at 6pm', ['customers']], [4, [5], 10, 'for the clean release notes', ['craft']], [1, [0], 5, 'for covering my customer call', ['teamwork']], [3, [4], 15, 'for the design review that saved us a week', ['ownership']], [5, [2], 5, 'for fixing the build', ['ownership']], [0, [1, 3], 5, 'for staying late on the launch', ['teamwork']]];
    const kudos = list.map(([g, rs, pts, msg, vals], i) => ({ id: `k${i}`, at: new Date(Date.now() - i * 26 * 3600e3).toISOString(), platform: 'slack', giverId: people[g][1], giverName: people[g][0], recipients: rs.map(n), points: pts, values: vals, message: msg }));
    return {
      kudos,
      overview: { month: new Date().toISOString().slice(0, 7), count: 7, givers: 6, recipients: 6, points: 60, values: { teamwork: 2, ownership: 2, customers: 1, craft: 2 }, monthBoard: [{ name: 'Sam', received: 2, points: 15 }, { name: 'Lee', received: 2, points: 10 }, { name: 'Priya', received: 1, points: 5 }, { name: 'Maya', received: 1, points: 15 }, { name: 'Alex', received: 1, points: 10 }, { name: 'Jordan', received: 1, points: 5 }], quiet: [{ name: 'Robin' }, { name: 'Casey' }] },
      settings: { values: ['teamwork', 'ownership', 'customers', 'craft'], requireValue: false, pointsOn: true, allowance: 100, timezone: 'Europe/London', digest: { channelId: 'C024BE91L', day: 5, hour: 15 }, notifyRecipients: true, rewards: [{ id: 'r1', name: 'Team lunch on us', points: 100 }, { id: 'r2', name: 'Extra day off', points: 500 }, { id: 'r3', name: '$25 to a charity you choose', points: 150 }] },
      redemptions: [{ id: 'd1', at: new Date().toISOString(), personName: 'Sam', reward: 'Team lunch on us', points: 100, status: 'requested' }],
      connections: { slackToken: true, slackSigning: true, teams: false, fromServer: { slack: false } },
      urls: { base: 'https://kudos.example.com', teams: 'https://kudos.example.com/teams/messages' },
      setup: { passwordSet: false },
    };
  }
  async function demoApi(path, method, body) {
    demo ??= demoState();
    if (path === '/state') return JSON.parse(JSON.stringify(demo));
    if (path === '/digest/preview') return { digest: { text: 'This week\'s kudos\n7 kudos this week, from 6 people to 6.\nThanked most: Sam (2), Lee (2), Alex (1).\nValues that came up: #craft (2), #ownership (2), #teamwork (2), #customers (1).\n\n• Lee gave Maya +15 for the design review that saved us a week\n• Jordan gave Lee +5 for jumping on the support queue at 6pm\n• Priya gave Sam and Lee +5 for staying late on the launch' } };
    let m;
    if ((m = /^\/kudos\/(\w+)$/.exec(path))) { demo.kudos = demo.kudos.filter((k) => k.id !== m[1]); return { ok: true }; }
    if ((m = /^\/redemptions\/(\w+)$/.exec(path))) { demo.redemptions.find((r) => r.id === m[1]).status = body.status; return { ok: true }; }
    if (path === '/settings' && body.settings?.rewards) { demo.settings.rewards = body.settings.rewards.filter((r) => r.name); return { ok: true }; }
    throw new Error('In the demo, nothing is sent to Slack and settings aren\'t saved.');
  }

  load();
})();
