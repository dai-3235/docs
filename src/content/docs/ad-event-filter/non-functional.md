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
| `checkCaps` | Up to 600K script calls a second | Over a third of Redis's load. With the filter's counting calls, Redis Cluster runs 32 primaries and 32 replicas ([tuning one pod](../one-pod/)) |
| Online event filter | About 600K events a second in batches of about 100 | 15 pods of 8 vCPU at 50% CPU, at an assumed 100 µs per event |
| Post filter | The same event rate, minutes to hours later | Sized on its [own page](../post-filter/) |

What holds the scale up: everything on the fast paths is in memory except one Redis round trip, every key has one owner, its Redis slot, so pods never synchronise, collectors batch, and every next step is taken on a measured trigger.

## 2. Latency: p99 under 40 ms for the filter

A latency target is met by spending the budget on purpose and keeping three things off the tail.

### The budget

| Step | p99 budget |
| --- | --- |
| Network, in and out | 4 ms |
| Decode a batch of about 100 events, wait in the evaluation queue | 3 ms |
| Signed id, lists, flags, stateless rules, all in memory | 2 ms |
| Redis call, a hard 5 ms timeout | 5 ms |
| Count rules, encode the reply | 2 ms |
| Total | 16 ms, leaving 24 ms of margin |

The pre-bid filter costs the ad server microseconds, plus one `checkCaps` call with a 5 ms timeout. The margin is deliberate: it absorbs a slow zone, a GC cycle and a burst without breaching 40 ms.

### What keeps the tail down

1. **One network hop, at most.** One pipelined Redis round trip; no queue or database on the path.
2. **Fan-out is tail amplification.** A batch that touches 8 Redis nodes waits for the slowest of 8 round trips, so its p99 is roughly one round trip's p99.9. Two fixes:
   - The gateway routes event beacons by user hash, so most batches touch one node.
   - `checkCaps` is read-only, so it can be hedged: after 2 ms (target) the same read goes to the shard's replica, which may be a few milliseconds behind. That cuts tails from a slow primary as well as from the network. Increments are never hedged, because they are not idempotent.
3. **No pauses.** Generational ZGC in the filter pods, exclusive cores so no pod is throttled, and on Redis no persistence, so no fork or fsync ever stalls the main thread, plus short scripts with bounded work.
4. **Fail fast, not late.** Hard timeouts, a partial result when counting is slow, and a bounded evaluation queue that rejects at once when full.
5. **Measure honestly.** p99 and p99.9 at the caller, not only at the server, and measured from when each request was due, not when it was sent. A stalled load generator otherwise hides the tail.

## 3. SLAs: online and offline are different contracts

| Service | Target (SLO) | When it misses |
| --- | --- | --- |
| Pre-bid and online filters | 99.99% available, p99 under 40 ms | Fail open with partial results; ads keep flowing |
| Feedback loop | 99% of flags and list changes enforced within 1 minute | The fast filters run on the last version: stale, not down |
| Streaming post filter | Lag p99 under 2 minutes | Flags arrive late; billing is unaffected |
| Batch, hourly provisional | Done within 30 minutes of the hour's end | Reports wait |
| Batch, final daily | Each day's spend final by 06:00 the next day on 99.9% of days | Charges and reports run on provisional numbers longer; at month end it delays the invoice. Alert on its progress, not only its failure |
| Advertiser reports (Query Service and OLAP) | Provisional rows from Flink within 5 minutes, final rows from Spark the next morning; p95 query under 2 s on pre-aggregated tables; 99.9% available | Reports go stale; nothing else is touched |
| ML Service | Training data daily from the final status in S3, with its rule and list versions; real-time features from Flink within a minute | A model scores on stale features; the ad server falls back to the light ranker if the service misses its deadline |

The rule underneath: an online target never depends on an offline system. Reports and models read copies, OLAP and feature snapshots, never the billing ledger in PostgreSQL. Internal targets stay tighter than anything promised outside.

## 4. Failover: losing a data centre

There are 3 data centres, and a user's traffic mostly stays in one. Replicate decisions and data. Do not replicate hot state.

| Part | Normally | With one data centre down | What it costs |
| --- | --- | --- | --- |
| Pre-bid and online filters | Active in every data centre, serving local traffic | Geographic routing moves the traffic to the others | Headroom only. The pods in section 1 are sized at 50% CPU for the whole peak, about a third in each of the 3 data centres. Lose one and the other two run the peak at about 75% CPU: the outage fits, but an attack during it eats the last margin |
| Rules, lists, flags | Mirrored to every data centre | Already there | Small |
| Redis counting state | A Redis Cluster in each data centre, primaries and replicas in different zones; a user's traffic mostly stays in one data centre | Moved users start from zero. Bursts slip for up to 10 minutes; caps undercount until Flink writes capped pairs into the new data centre's Redis | Nothing, by accepting it. Cross-region replication of counts would add lag or a cross-region round trip, and the post filter keeps billing exact anyway |
| Event pipeline | Local Kafka, three replicas across zones, mirrored to the central region | At most the last seconds not yet mirrored are lost. SDK resends to another data centre are safe, because signed ids and deduplication remove the copies ([late events and dedupe](../late-events/)) | Transfer of about 600K × 300 bytes, 180 MB a second or 15 TB a day (assumption); most of it is needed for central processing anyway |
| Post filter | One primary region; S3 replicated to a second | The batch reruns in the second region. Streaming either runs a warm standby or falls back to hourly batch flags | A warm standby doubles streaming compute; falling back is free but slows the feedback loop |

Is it expensive? Not on the online side: it is mostly the headroom already carried for attack surges. The real costs are cross-region transfer, a second copy of storage, and whether to keep a warm streaming standby. I'd run the online tiers active-active, never synchronise counts, keep one central post filter with replicated storage and a cold batch rerun, and add the warm streaming standby only if a slower feedback loop during an outage would cost real money.

Evacuate one data centre on a schedule. Failover that is never practised does not work on the day it is needed.

## 5. Monitoring: what matters, and what pages someone

### Page someone

| Signal | Why it is critical |
| --- | --- |
| Online p99 or error rate over budget, measured at the ad servers and collectors | The serving path is slowing |
| Fail-open rate: `checkCaps` timeouts and partial results, by Redis shard | Caps and bursts are not being enforced |
| A sudden change in the invalid traffic rate, by rule, source or data centre | A drop usually means a filter broke; a spike, an attack or a bad list. Alert on change, not level |
| Age of the list and flag versions in any pod | A feed has silently stopped |
| Streaming lag beyond the feedback target | Attacks run longer than they should |
| Final batch pass at risk of missing its daily deadline, above all at month end | The monthly invoice would be cut from provisional numbers |
| Event counts that do not reconcile between stages: ingestion, Kafka, S3, Spark | Lost events are lost money |

### Watch daily

- Pre-bid catch rate and false block rate ([feedback and lists](../feedback-and-lists/)).
- Disagreement between the fast filters and the final status, by rule and list version.
- Over-cap rate, billable impressions and revenue, by data centre.
- Duplicate rate, lateness p99 and the share beyond the acceptance bound, by platform.

### To diagnose

- JVM: GC pauses, bytes allocated per event, throttled CPU periods, evaluation queue depth.
- Redis: main-thread CPU per shard, slow log, memory against `maxmemory`, replication lag, failovers; flag set size against its cap in the filter pods.
- Kafka: consumer lag and under-replicated partitions.

Every event is stored with the rule and list versions behind its status, so any number on a dashboard can be traced to the rule behind it.

## Open questions

- Is the invoice monthly, and how many days into the next month is it cut? That sets the month-end deadline; the daily one is a target.

## What to do on Monday

Write the latency budget for your own filter as a table like section 2, then measure each row at p99 from the caller's side. The row that does not fit is where the next week goes.

## Sources

- Finagle, MethodBuilder (`idempotent` and backup requests): https://twitter.github.io/finagle/guide/MethodBuilder.html
- Finagle, Clients (timeouts, retry budgets): https://twitter.github.io/finagle/guide/Clients.html
- Kafka, replication and the design of the log: https://kafka.apache.org/44/design/design/
