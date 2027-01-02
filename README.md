# Release Health Radar

An Expo dashboard that combines a simulated mobile-release model with live engineering signals from the open-source [`expo/expo`](https://github.com/expo/expo) repository.

The app models a small data product that answers one mobile-platform question:

> Did this EAS Update release make the app healthier or riskier?

## What it demos

- Expo and React Native UI
- Mock EAS release telemetry
- Crash-rate and baseline comparison
- Data-quality checks for schema errors, duplicates, and late events
- Explainable rollout recommendations
- Live repository, commit, and GitHub Actions data from `expo/expo`
- A mobile-first dashboard that can be demoed in under two minutes

## Data sources

The **Health**, **Anomalies**, and **Pipeline** views use a small synthetic telemetry fixture defined in `App.tsx`. It represents the production data a real system would receive from EAS Update metadata plus an app-observability provider.

The **Expo OSS** view fetches live public data directly from GitHub with no stored token:

- `GET /repos/expo/expo`
- `GET /repos/expo/expo/actions/runs`
- `GET /repos/expo/expo/commits`

The app calculates recent CI success from completed runs with pass or fail outcomes. Failures, startup failures, and timeouts count as failures. Cancelled, skipped, neutral, and other non-decisive outcomes are excluded. Each workflow run and commit links back to its source on GitHub. If GitHub is unavailable or rate-limited, the UI shows an explicit error.

Each load makes three of the 60 requests GitHub allows per hour without a token.
Returning to the tab keeps the loaded data. Select **Refresh** to fetch again.

## Run it

```bash
npm install
npm run web
```

For iOS or Android:

```bash
npm run ios
npm run android
```

## Verify changes

Use Node.js 24. The tests import TypeScript directly and need its built-in type stripping.

```bash
npm ci
npm run typecheck
npm test
npm run build:web
```

GitHub Actions runs the same four commands on pull requests and updates to `main`.
The web build catches bundling errors that the type check and unit tests miss.

## Crash-rate range

Each release shows a 95% Wilson range for its crash rate. If the range includes
the baseline, the sample is too small to separate the gap from chance. The range
is context only. Rollout rules still use the observed rate.

## CI metrics

Each refresh samples the latest 100 workflow runs, the most GitHub returns in one
request. Most `expo/expo` runs are skipped or await approval, so a busy hour can
still leave few pass/fail results. Check the counts next to each rate.

The CI dashboard scopes metrics and recent rows by branch, trigger and workflow file.
A selected filter stays visible when a refresh removes its matches. Clear it to
restore the broader sample. Workflows are identified by file because some set a
new run name each time, such as one per issue.

Unretried success uses only runs still on attempt one, so it cannot recover
earlier outcomes of rerun workflows. Median feedback time measures creation to
last update for first-attempt pass/fail results, including queue time. Failed
runtime sums valid execution windows of failed runs, including reruns, and can
include overlapping time. It is not a billing metric. The unfinished breakdown
separates queued, running and other pending states.

There is no queue wait metric. GitHub sets a first attempt's start time to its
creation time, so workflow runs cannot show the wait. First-attempt runtimes include it.

Failure hotspots list the three workflows with the most failed runs. Counts use
only runs that passed or failed, so cancelled and skipped runs are left out.
