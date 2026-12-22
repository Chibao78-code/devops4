# Postmortem: <short title> (<YYYY-MM-DD>)

<!--
Copy to docs/postmortems/YYYY-MM-DD-<name>.md within 24 hours of the incident or game day (plan 8.1
step 7, section 8.3). Blameless: describe what the system and the process allowed, never who was
wrong. Every time is Vietnam time (ICT, UTC+7) in HH:MM:SS. Delete these comments when done.
-->

| Field | Value |
|---|---|
| Game day / incident | GD-<n> (docs/gamedays/GD-<n>.md) or real incident |
| Environment | local / staging |
| Severity | critical / warning |
| Incident commander | <name> |
| Fault injected by / scribe | <name> |
| Status | draft / reviewed / action items done |
| Related alerts | <AlertName> (runbook link) |

## Summary

<!-- Three to five sentences: what broke, who noticed it and how, what fixed it, how long it took. -->

## Impact

| Measure | Value | Source |
|---|---|---|
| Duration of user impact (T0 to T3) | <mm:ss> | timeline below |
| Failed or rejected orders | <n> | `sum(increase(http_server_request_duration_seconds_count{service="api", route="/api/orders", status_code=~"5.."}[<duration>]))` |
| Orders oversold / stuck / lost | <n> | `flashmart_inventory_oversold_units`, `flashmart_orders_pending_stuck` |
| Revenue affected (VND) | <n> | `increase(flashmart_revenue_vnd_total[<duration>])` compared with the same window of a normal day |
| Error budget burned | <x>% of the 30-day budget of <slo> | SLO dashboard (`flashmart-slo`) |

## Timeline (Vietnam time)

| Time | Event | Evidence (dashboard panel, log query, alert) |
|---|---|---|
| T0 <hh:mm:ss> | Fault injected / bad release deployed | `chaos.toggled` log, `flashmart_chaos_fault_enabled`, deploy annotation |
| T1 <hh:mm:ss> | First alert received in Telegram: <AlertName> | Telegram message |
| <hh:mm:ss> | Investigation step: <what was looked at and what it showed> | |
| T2 <hh:mm:ss> | Mitigation applied: <rollback, switch off, config change> | |
| T3 <hh:mm:ss> | Stable again: SLIs back to normal for 10 minutes, alerts resolved | RESOLVED message |

## Detection

- How it was detected: <alert / dashboard / user report / synthetic check>.
- MTTD = T1 - T0 = <mm:ss>. Expected by the hypothesis: <mm:ss>.
- Did the right alert fire, with the right severity and a useful runbook? Which alerts were
  inhibited, and which ones were noise?

## Root cause (5 whys)

1. Why did <symptom> happen? Because ...
2. Why ...? Because ...
3. Why ...? Because ...
4. Why ...? Because ...
5. Why ...? Because ... (the root cause: a missing safeguard, not a person)

## Resolution

- What was done at T2, with the exact commands (rollback tag, chaos switch off, ...).
- MTTR = T3 - T0 = <mm:ss>.
- How stability was confirmed (which SLIs, for how long).

## DORA (plan 13.1, dashboard `flashmart-dora`)

<!--
Prometheus cannot see these, so they are recorded by hand. Real incidents and game days both count;
mark game days so the yearly numbers can leave them out.
-->

| Field | Value |
|---|---|
| Time to restore (T3 - T0) | <minutes> |
| Caused by a change (change failure) | yes / no / game day (fault injected) |
| Change that caused it | <image tag, e.g. sha-1a2b3c4> or none |
| Remediated by | rollback (counted by `rollback-staging.sh`) / fix forward (deploy <tag>, not counted by the dashboard) / switch off |
| Annotation added | yes: region T0 to T3, tags `incident`, `GD-<n>` (command in the dashboard's "How time to restore gets here" panel) |

## What went well

-

## What went poorly

-

## Where we got lucky

-

## Action items

| Action | Type (prevent / detect / mitigate / process) | Owner | Due date | Issue / branch |
|---|---|---|---|---|
| <action> | prevent | <name> | <YYYY-MM-DD> | <#issue or fix/gdN-...> |

## Before and after the fix (plan S6-06)

<!-- Fill in once the action item is done and the game day is run again. -->

| Measure | Before | After |
|---|---|---|
| MTTD | | |
| MTTR | | |
| <main SLI, e.g. checkout p95> | | |
