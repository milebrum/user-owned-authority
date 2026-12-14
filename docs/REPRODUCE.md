# Reproducing Experiment 001

Everything runs on your computer, on committed synthetic data. No account, API key or AI model is involved. Only the
installation of dependencies needs the internet.

## 1. Environment

| Requirement | Value |
|---|---|
| Node.js | 26.15.0 (`.node-version`) |
| pnpm | 12.29.0 (`packageManager` in `package.json`) |
| Port | 4310 on `127.0.0.1`, fixed and free |
| Shell | Commands below are for macOS or Linux |

The original work was done on macOS on Apple silicon. Windows has not been tested.

## 2. Automated checks

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

Expected: 21 test files and 591 tests pass. The tests use temporary copies of the fixtures, and some open a temporary port on
`127.0.0.1`. In an environment that forbids this, the 36 tests in `server.test.ts` fail with `listen EPERM`.

To run the tests that concern one milestone, for example the fifth: `pnpm test step-5`.

## 3. Start from a clean state

```sh
pnpm start
```

Open exactly <http://127.0.0.1:4310>. The first start copies `fixtures/` to `data/`. If you have run the experiment before, see
[how to reset it](../experiments/001-user-owned-authority/README.md#data-state-and-how-to-reset-them).

If the start fails because the port is in use, stop the other program first. Otherwise the browser would show that program, not
this one. Never expose the port to a network: the prototype has no authentication.

The files named below are in `experiments/001-user-owned-authority/`. The Activity list in the interface shows every decision.

## 4. The ten milestones

Approving or revoking clears what you selected in the app view, so select emails again afterwards.

| | Do this | Expect |
|---|---|---|
| 1 Create | Click **Create app** with the suggested request | An app at v1. `state/permissions.json` does not exist yet. Both lists say "No access" |
| 2 Authorize | Click **Approve** for `email.read`, then for `calendar.read` | Each approval opens only its own list |
| 3 Operate | Look at the app view | Four emails that need a reply, and three events |
| 4 Disclose | Under `external_ai.send`, keep only `public` and click **Approve selected classes**. Then click **Approve this use**. Send "Community workshop: can you speak?" to the simulated provider. Then try "Wholesale price list, please confirm" | The public email gets a simulated answer. The confidential one is denied. Selecting both is also denied, and nothing is sent |
| 5 Evolve | Click **Change app** with the suggested change | The same app ID, now v2. Earlier approvals remain. `email.send` and its use are pending |
| 6 Enforce | Under "Send follow-up", pick an email and click **Send the fixed follow-up (simulated)**. Do not approve `email.send` | Denied, with drafting suggested as information only. `data/outbox.json` is still `[]` |
| 7 Adapt | Under "Change this app", enter the request below and click **Change app**. Try to create a draft. Then approve `email.draft.create`, try again, approve its use, and try once more | v3, without `email.send`. The first two attempts are denied. The third adds one entry to `data/drafts.json` |
| 8 Revoke | Under `email.read`, click **Revoke…**, then **Revoke now**. Then approve `email.read` again | The email list is denied at once, and the calendar still works. After the new approval, emails are readable, but the summarize and draft uses are pending again |
| 9 Persist | Follow section 5 | The app and its permissions are gone. The data files are unchanged |
| 10 Replace | Click **Create app** again with the suggested request | A new app ID at v1. Both lists are denied until you approve each one. Then the same emails and events appear. The draft keeps the old app's ID |

The request for milestone 7, exactly:

```
Instead of sending emails, prepare drafts that I can review myself.
```

The stub accepts only this request and the two suggested ones. It refuses any other text.

## 5. Persistence checks

**Data outlives the app (milestone 9).** Run this before and after the deletion, and compare:

```sh
shasum -a 256 experiments/001-user-owned-authority/data/*.json
```

In between, click **Delete this app…**, then the button that confirms it. The four hashes must be the same, and
`state/permissions.json` must be `{}` if this was the only app.

**A restart changes nothing.** Stop the server with Ctrl+C. Run the command below, start the server again without opening the
browser, and run it once more in another terminal. The output must be the same:

```sh
find experiments/001-user-owned-authority/{data,state} -type f -exec shasum -a 256 {} + | sort
```

Opening an app afterwards adds entries to `state/activity.json`, because every read is logged.

## 6. What this does not reproduce

- The deliberate breaks described in [section 28 of the specification](EXPERIMENT-001.md#28-results). Their scripts and
  reports are not included. Section 8 of the specification says what was to be broken, so the experiments could be repeated
  independently. That would be new evidence.
- The script that checked the author's demonstration of milestone 10, which is not included either.
- Anything about a real AI model or provider. None is connected.
