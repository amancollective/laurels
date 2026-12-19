# Contributing to Laurels

Thanks for helping. Laurels is about people thanking each other. Changes that keep giving kudos quick, the points fair and the round-up warm are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install: Laurels uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # run the tests (they use a pretend Slack)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: Slack and Teams requests, the dashboard and its API. |
| `src/kudos.js` | Reads a kudos message: who it's for, points, values, and the rules for giving. |
| `src/slack.js` | Checks Slack's signatures, builds the messages and the app manifest, and calls Slack. |
| `src/teams.js` | Checks Teams' signatures and reads kudos sent from Teams. |
| `src/digest.js` | Writes the weekly round-up. |
| `src/store.js` | Kudos, people, rewards and settings, kept as JSON files. |
| `site/app/` | The dashboard, and the demo. |
| `test/` | Tests using Node's built-in test runner and a pretend Slack. |

## Guidelines

- **Quick to give.** A kudos should take a few seconds and one line.
- **Fair points.** Nobody can give points to themselves or past their monthly allowance, and points never turn into money inside Laurels.
- **Only what people chose to share.** Laurels stores the kudos people post, never other messages.
- **No dependencies.** The server uses only Node; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [MIT licence](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
