---
title: "Non-functional requirements: scale, latency, SLAs, failover and monitoring"
description: "How the ad event filter meets 600K ad requests per second and a 40 ms filter budget, what each part promises, how it survives losing a data centre, and what to watch."
draft: false
sidebar:
  label: Non-functional requirements
  order: 9
---

The other pages design the parts. This one sets what they must deliver together, and how: the load, the latency budget, the promise each part makes, what happens when a data centre goes down, and the few metrics that should wake someone up. Every figure is a target or an assumption to replace with measurement.

## 1. Scale: 600K ad requests per second

The peak is 600,000 ad requests per second, with events at about the same rate: roughly one impression per served request plus a few percent clicks.

| Tier | Load at peak | What it means |
| --- | --- | --- |
| Pre-bid filter | 600K lookups a second | In the ad servers' own process, a few microseconds each. It scales with the ad servers and adds nothing to size |
| `checkCaps` | Up to 600K calls a second | The counting service's largest cost: about 30 cores at an assumed 50 µs per call. The counting service grows to 18 pods ([tuning one pod](../one-pod/)) |
| Online event filter | About 600K events a second in batches of about 100 | 15 pods of 8 vCPU at 50% CPU, at an assumed 100 µs per event |
| Post filter | The same event rate, minutes to hours later | Sized on its [own page](../post-filter/) |

What holds the scale up: everything on the fast paths is in memory, every key has one owner so pods never synchronise, collectors batch, and every next step is taken on a measured trigger.

## 2. Latency: p99 under 40 ms for the filter

A latency target is met by spending the budget on purpose and keeping three things off the tail.

### The budget

| Step | p99 budget |
| --- | --- |
| Network, in and out | 4 ms |
| Decode a batch of about 100 events, wait in the evaluation queue | 3 ms |
| Signed id, lists, flags, stateless rules, all in memory | 2 ms |
| Counting call, a hard 5 ms timeout | 5 ms |
| Count rules, encode the reply | 2 ms |
| Total | 16 ms, leaving 24 ms of margin |

The pre-bid filter costs the ad server microseconds, plus one `checkCaps` call with a 5 ms timeout. The margin is deliberate: it absorbs a slow zone, a GC cycle and a burst without breaching 40 ms.

### What keeps the tail down

1. **One network hop, at most.** No queue, database or remote cache on the path.
2. **Fan-out is tail amplification.** A batch that touches 8 counting owners waits for the slowest of 8 calls, so its p99 is roughly one call's p99.9. Two fixes:
   - Collectors group events by user hash before batching, so most batches touch one owner.
   - `checkCaps` is read-only, so it can be hedged: Finagle's backup requests send a second copy after a delay, within a bound on extra load. Each user has one owner, so the copy goes to the same instance over another connection. That cuts tails from the network and from a stalled connection, not from a slow owner; a slow owner is handled by the timeout. Increments are never hedged, because they are not idempotent.
3. **No pauses.** Generational ZGC, single-writer shards with no locks, counting tables pre-sized so they never resize under load (every spike in the prototype was a resize), and exclusive cores so the pod is never throttled.
4. **Fail fast, not late.** Hard timeouts, a partial verdict when counting is slow, and a bounded evaluation queue that rejects at once when full.
5. **Measure honestly.** p99 and p99.9 at the caller, not only at the server, and measured from when each request was due, not when it was sent. A stalled load generator otherwise hides the tail.

## 3. SLAs: online and offline are different contracts

| Service | Target (SLO) | When it misses |
| --- | --- | --- |
| Pre-bid and online filters | 99.99% available, p99 under 40 ms | Fail open with partial verdicts; ads keep flowing |
| Feedback loop | 99% of flags and list changes enforced within 1 minute | The fast filters run on the last version: stale, not down |
| Streaming post filter | Lag p99 under 2 minutes | Flags arrive late; billing is unaffected |
| Batch, hourly provisional | Done within 30 minutes of the hour's end | Reports wait |
| Batch, final daily | Each day's spend final by 06:00 the next day on 99.9% of days | Charges and reports run on provisional numbers longer; at month end it delays the invoice. Alert on its progress, not only its failure |
| Analytics dashboards | Data fresh within 1 hour; p95 query under 2 s on pre-aggregated tables; 99.9% available | Dashboards go stale; nothing else is touched |
| ML services | Training data daily and correct as of each event, labelled by final verdicts with their rule and list versions; online features pushed like flags and read in memory | A model scores on stale features, never on a remote call |

The rule underneath: an online target never depends on an offline system. Dashboards and models read copies, an analytics store and feature snapshots, never the billing tables. Internal targets stay tighter than anything promised outside.

## 4. Failover: losing a data centre

There are 3 data centres, and a user's traffic mostly stays in one. Replicate decisions and data. Do not replicate hot state.

| Part | Normally | With one data centre down | What it costs |
| --- | --- | --- | --- |
| Pre-bid and online filters | Active in every data centre, serving local traffic | Geographic routing moves the traffic to the others | Headroom only. The pods in section 1 are sized at 50% CPU for the whole peak, about a third in each of the 3 data centres. Lose one and the other two run the peak at about 75% CPU: the outage fits, but an attack during it eats the last margin |
| Rules, lists, flags | Mirrored to every data centre | Already there | Small |
| Counting state | Local to each data centre; a user's traffic mostly stays in one | Moved users start from zero. Bursts slip for up to 10 minutes; caps undercount until capped pairs return through the feedback loop | Nothing, by accepting it. Synchronising counts across data centres would add a cross-region round trip to every call, and the post filter keeps billing exact anyway |
| Event pipeline | Local Kafka, three replicas across zones, mirrored to the central region | At most the last seconds not yet mirrored are lost. SDK resends to another data centre are safe, because signed ids and deduplication remove the copies ([late events and dedupe](../late-events/)) | Transfer of about 600K × 300 bytes, 180 MB a second or 15 TB a day (assumption); most of it is needed for central processing anyway |
| Post filter | One primary region; the event store replicated to a second | The batch reruns in the second region. Streaming either runs a warm standby or falls back to hourly batch flags | A warm standby doubles streaming compute; falling back is free but slows the feedback loop |

Is it expensive? Not on the online side: it is mostly the headroom already carried for attack surges. The real costs are cross-region transfer, a second copy of storage, and whether to keep a warm streaming standby. I'd run the online tiers active-active, never synchronise counts, keep one central post filter with replicated storage and a cold batch rerun, and add the warm streaming standby only if a slower feedback loop during an outage would cost real money.

Evacuate one data centre on a schedule. Failover that is never practised does not work on the day it is needed.

## 5. Monitoring: what matters, and what pages someone

### Page someone

| Signal | Why it is critical |
| --- | --- |
| Online p99 or error rate over budget, measured at the ad servers and collectors | The serving path is slowing |
| Fail-open rate: `checkCaps` timeouts and partial verdicts | Caps and bursts are not being enforced |
| A sudden change in the invalid traffic rate, by rule, source or data centre | A drop usually means a filter broke; a spike, an attack or a bad list. Alert on change, not level |
| Age of the list and flag versions in any pod | A feed has silently stopped |
| Streaming lag beyond the feedback target | Attacks run longer than they should |
| Final batch pass at risk of missing its daily deadline, above all at month end | The monthly invoice would be cut from provisional numbers |
| Event counts that do not reconcile between stages: collector, Kafka, store, batch | Lost events are lost money |

### Watch daily

- Pre-bid catch rate and false block rate ([feedback and lists](../feedback-and-lists/)).
- Disagreement between the fast filters and the final verdicts, by rule and list version.
- Over-cap rate, billable impressions and revenue, by data centre.
- Duplicate rate, lateness p99 and the share beyond the acceptance bound, by platform.

### To diagnose

- JVM: GC pauses, bytes allocated per event, throttled CPU periods, evaluation queue depth.
- Counting service: table fill and resizes, flag set size against its cap.
- Kafka: consumer lag and under-replicated partitions.

Every verdict carries its rule and list versions, so any number on a dashboard can be traced to the rule behind it.

## Open questions

- Is the invoice monthly, and how many days into the next month is it cut? That sets the month-end deadline; the daily one is a target.

## What to do on Monday

Write the latency budget for your own filter as a table like section 2, then measure each row at p99 from the caller's side. The row that does not fit is where the next week goes.

## Sources

- Finagle, MethodBuilder (`idempotent` and backup requests): https://twitter.github.io/finagle/guide/MethodBuilder.html
- Finagle, Clients (timeouts, retry budgets): https://twitter.github.io/finagle/guide/Clients.html
- Kafka, replication and the design of the log: https://kafka.apache.org/44/design/design/
