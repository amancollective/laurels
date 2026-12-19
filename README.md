<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/laurels-logo-on-dark.svg">
    <img src="assets/brand/laurels-logo.svg" alt="Laurels" width="300">
  </picture>
</p>

<p align="center"><b>Make "thank you" visible.</b><br>Laurels lets your team give each other kudos in Slack (and Microsoft Teams), tagged with your company values, with small points people can turn into rewards. A weekly round-up, a dashboard, and nothing to pay. You host it.</p>

<p align="center">
  <a href="#install-it"><b>Install it</b></a> ·
  <a href="https://amancollective.github.io/laurels/app/">Try the dashboard demo</a> ·
  <a href="#how-people-use-it">How people use it</a> ·
  <a href="#microsoft-teams">Teams</a>
</p>

![A channel where teammates give each other kudos with points and value hashtags, beside the Laurels dashboard showing this month's kudos, the most thanked people and company values.](docs/example.png)

## What it does

People do great work every week, and most of it is thanked in a private message, if at all. Over time, the people who quietly carry the team feel invisible. Laurels makes thanking someone in public take five seconds.

- **Kudos in a line.** `/kudos @Priya +10 for rewriting the onboarding doc #craft` posts it in the channel for everyone to see. Type just `/kudos` for a short form instead.
- **Your company values.** Tag kudos with your values as hashtags, and see which ones actually show up in people's work.
- **Points and rewards.** Everyone gets a monthly allowance of points to give away (100 by default). People save the points they receive for rewards you set, like a team lunch or an extra day off. Points aren't money, and Laurels never pays anyone: you hand out the rewards yourselves.
- **A weekly round-up.** Every week, Laurels posts the highlights in a channel you choose: how many kudos, who was thanked most, which values came up, and a few kudos in full.
- **A dashboard.** This month's kudos, the most thanked people, your values, every kudos with a spreadsheet download, reward requests, and a gentle list of people who haven't been thanked in a while.

[Try the dashboard demo](https://amancollective.github.io/laurels/app/) with a made-up team.

## Install it

You need somewhere Slack can reach Laurels over HTTPS. Pick one way:

### On Render

1. Fork this repository on GitHub.
2. In [Render](https://render.com), click **New**, then **Blueprint**, and pick your fork. Render reads `render.yaml` and sets everything up, with a small disk for your kudos. The disk needs one of Render's paid plans; on the free plan the kudos would be lost each time the app restarts.
3. When Render asks for `LAURELS_PUBLIC_URL`, enter your app's address, like `https://laurels-yourteam.onrender.com`.
4. Open that address and sign in. The password is the `LAURELS_PASSWORD` value Render made for you, under **Environment**. Then [connect Slack](#connect-slack).

### With Docker

```bash
docker build -t laurels .
docker run -d -p 8080:8080 -v laurels-data:/data \
  -e LAURELS_PASSWORD='choose-a-long-password' \
  -e LAURELS_PUBLIC_URL='https://kudos.yourcompany.com' \
  laurels
```

Put it behind HTTPS (for example with Caddy, or your host's own), then [connect Slack](#connect-slack).

### On your own computer, to look around

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/amancollective/laurels.git
cd laurels
npm start
```

Open [http://localhost:8080](http://localhost:8080). Slack can't reach your own computer, so use a server for the real thing.

## Connect Slack

You'll need to be allowed to add apps to your Slack workspace.

1. In Laurels, open **Settings** and press **Download the app manifest**. It already has your server's address in it.
2. Go to [api.slack.com/apps](https://api.slack.com/apps?new_app=1), choose **Create New App**, then **From a manifest**, pick your workspace and paste the manifest.
3. Choose **Install to Workspace** and allow it.
4. Copy the **Bot User OAuth Token** (under **OAuth & Permissions**, it starts with `xoxb-`) and the **Signing Secret** (under **Basic Information**) into Laurels' **Settings**, and press **Test the connection**.
5. To get the weekly round-up, pick a channel (Laurels needs its ID, at the bottom of the channel's details in Slack) and a day and time.

The app asks Slack for only what it needs: to add the `/kudos` command, post messages (also in public channels it hasn't joined), look up people's names, and send people a direct message when they get kudos. To use the kudos form in a private channel, add Laurels to it first with `/invite @Laurels`.

## How people use it

| Type this in Slack | What happens |
| --- | --- |
| `/kudos @Priya for covering my customer call` | Posts the kudos in the channel and lets Priya know. |
| `/kudos @Priya @Sam +10 for the launch #teamwork` | Kudos to both, with 10 points each and a value. |
| `/kudos` | Opens a short form to fill in instead. |
| `/kudos me` | Shows only you your kudos, points and what you have left to give. |
| `/kudos top` | Shows only you this month's most thanked. |
| `/kudos rewards` | Shows only you the rewards and their points. |
| `/kudos redeem 1` | Asks for reward number 1. It shows up in the dashboard for you to hand out. |

People can't give kudos to themselves, or more points than they have left this month (the allowance resets on the 1st, in the time zone you set).

## Microsoft Teams

Teams works through an outgoing webhook, which takes a team owner a few minutes and needs no app registration. It works one team at a time.

1. In Teams, open the team, choose **Manage team**, then **Apps**, then **Create an outgoing webhook**.
2. Name it Laurels and, for the callback address, use the Teams address shown in Laurels' **Settings** (it ends in `/teams/messages`).
3. Copy the security token Teams shows into Laurels' **Settings**.

Then people write `@Laurels @Sam +5 for fixing the build #teamwork` in that team's channels, and Laurels replies with the kudos. `@Laurels me` and `@Laurels top` work too. The weekly round-up and direct messages are Slack only for now. A full Teams app, with a form and messages in chat, needs an Azure app registration and admin approval; it isn't part of this first version.

## Settings

| Setting | What it does |
| --- | --- |
| `LAURELS_PASSWORD` | The dashboard password. Needed on any server. |
| `LAURELS_PUBLIC_URL` | The address Slack reaches Laurels at, used in the manifest. |
| `LAURELS_SLACK_TOKEN`, `LAURELS_SLACK_SIGNING_SECRET` | Optional. The Slack app's bot token and signing secret, instead of entering them in **Settings**. |
| `LAURELS_TEAMS_TOKEN` | Optional. The Teams outgoing webhook's security token. |
| `LAURELS_SECRET` | Optional. Signs your sign-in cookie. Set a long random value so sign-ins survive restarts. |
| `LAURELS_DATA_DIR` | Where everything is kept. Default `./data`. |
| `LAURELS_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Laurels checks Slack's and Teams' signature on every request, so nobody else can post kudos through it. It keeps only the kudos people post, never other messages. Slack tokens you enter are stored in the data folder, readable only by the account running Laurels.

## Making changes

```bash
npm test     # reading kudos, the rules, Slack and Teams requests (with a pretend Slack), rewards, the round-up and the dashboard
```

How a kudos is read and the rules for giving are in `src/kudos.js`; the round-up's wording is in `src/digest.js`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Laurels is made by **Aman Dudeja**. If you'd like it set up for your team, or a fractional CFO for the rest of your finance function, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Laurels is released under the [MIT licence](LICENSE). You can use it, change it and build it into your own product, including a paid one. We chose MIT because a recognition tool works best when every team can adapt it freely to how they say thank you.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The team in the demo is made up. Slack and Microsoft Teams are trademarks of their owners, and Laurels isn't connected with them. The Laurels name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome, especially from people running Laurels with their own teams. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
