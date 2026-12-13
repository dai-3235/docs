---
title: "Late events and deduplication"
description: "How the ad event filter identifies each event, removes duplicates at every layer, and handles events that arrive late without rewriting decisions already billed."
draft: false
sidebar:
  label: Late events and dedupe
  order: 6
---

Late events and duplicates are one problem seen twice. Both come down to two questions: what is this event's identity, and what is its time? Get those right and the algorithms are simple. Get them wrong and no algorithm saves you. This page covers both, across the [online filter](../online-filter/) and the [post filter](../post-filter/).

## 1. Identity: a signed impression id

You can only deduplicate what you can identify, so the ad server mints the identity when it serves the ad.

- **Impression id.** A token of request id, slot, campaign and serve time, signed with an HMAC, embedded in the ad markup. Every beacon for that impression carries it.
- **A click carries its impression's id.** A click with no valid impression behind it is invalid by definition.
- **A forged or altered token fails the signature check.** It is rejected at the first online check, for the cost of one HMAC.

Every duplicate of one impression then shares an id, and every event carries a time the client cannot fake.

## 2. Two clocks

| Clock | Set by | Used for |
| --- | --- | --- |
| Serve time | The ad server, inside the signed token | Windows, frequency caps, and the day an event belongs to |
| Receive time | The ingestion service, on arrival | Lateness, which is receive time minus serve time, and the hourly partitions in S3 |

Neither comes from the client, whose clock an attacker controls. Counting by serve time puts a late event in the window where it happened, not where it arrived. Receive time says how late it is.

## 3. Where duplicates come from

| Source | Same id? | Caught by |
| --- | --- | --- |
| The SDK or pixel fires twice, a page reload, an offline resend | Yes | Every layer below |
| A collector retries `filterEvents` | Yes | The online cap check; the batch pass exactly |
| A collector writes to Kafka twice: it crashed after the write, before the ack | Yes | The post filter |
| The streaming job restarts and reprocesses, at least once | Yes | Streaming deduplication |
| A sink rewrites a file after a failure | Yes | The batch pass |
| An attacker replays one beacon many times | Yes | Batch deduplication, plus a rule: many copies of one id is invalid traffic in itself |

Kafka's idempotent producer only removes the producer's own retries within a session. It does nothing for client resends or a collector crash, so deduplication by event id belongs to the application whatever Kafka does.

## 4. Deduplication at each layer

Cheap where it must be fast, exact where it is final.

### Online: only where money is decided

Deduplicating every event across pods would need a routed lookup per event, too expensive for the call. So the online filter deduplicates only frequency caps. Each cap entry in Redis keeps a 4-byte hash of the impression id with each of a pair's last N cap entries, and a duplicate impression finds its own hash and is skipped. Four bytes collide now and then, a handful of times a day at this volume; online caps are approximate anyway, and the batch pass is exact.

Burst counts take duplicates as they come. Thresholds have margin, and a burst of duplicates is suspicious in its own right.

### Streaming: approximate, bounded memory

The labelled events topic is keyed by user, and Flink keeps that partitioning, so every copy of one event lands on the same subtask. Deduplication is local, with no shuffle.

Each subtask keeps, per partition it reads, six Bloom filters of 2 minutes each, about 12 minutes in all, and drops the oldest every 2 minutes. That is about 1.7 million ids per partition per 12 minutes with 256 partitions (assumption), and with each filter sized for a 0.1% false positive rate, about 3 MB per partition; checking all six gives about 0.6%. A false positive drops a real event from a long-window count, a slight undercount, which is the safe direction for flagging.

#### How a Bloom filter answers "seen before?"

A Bloom filter is a bit array plus k hash functions. Inserting an id sets the k bits its hashes point to. Checking an id reads the same k bits. A small example with 10 bits and two hash functions:

```txt title="bloom-filter-walkthrough"
1. Start, empty           [0 0 0 0 0 0 0 0 0 0]   index 0..9

2. Insert click_A         hash1 -> 2, hash2 -> 7
                          [0 0 1 0 0 0 0 1 0 0]

3. Insert click_B         hash1 -> 5, hash2 -> 7 (already 1, stays 1)
                          [0 0 1 0 0 1 0 1 0 0]

4. Check click_C          hash1 -> 1 (0), hash2 -> 5 (1)
                          one bit is 0: never seen. Definitely new.

5. Check click_A again    hash1 -> 2 (1), hash2 -> 7 (1)
   (a network retry)      all bits are 1: probably a duplicate.
```

Three properties follow, and they decide where it can be used:

- **No false negatives.** If any of the bits is 0, the id was never inserted. A real duplicate is always caught while its filter is still kept.
- **False positives.** All bits can be 1 because other ids set them, as index 7 was set by both click_A and click_B. A new event can then be taken for a duplicate and dropped. That is why the streaming job may use one and billing may not: a dropped real event makes a long-window count slightly low, which only delays a flag. In the batch, the same mistake would drop a billable event, so the batch deduplicates exactly by event id.
- **No delete.** A bit may be shared by many ids, so nothing can be removed. That is why the job rotates whole filters: dropping the oldest 2-minute filter forgets its ids at once, and memory stays bounded.

Sizing is arithmetic. For n ids and a false positive rate p, the filter needs m = −n · ln p ÷ (ln 2)² bits and k = (m ÷ n) · ln 2 hash functions. At p = 0.1%, that is about 14.4 bits per id and 10 hash functions. One 2-minute filter here holds about 285,000 ids, so about 0.5 MB, and six of them about 3 MB per partition. Checking an event means asking all six filters, so the false positive rates add up to about 0.6%.

Bloom filters are used only where a wrong "duplicate" is cheap:

| Layer | Deduplication | Why |
| --- | --- | --- |
| Online | A 4-byte impression id hash on each cap entry in Redis | Only caps decide money online; the hash is exact enough there and costs 4 bytes |
| Streaming (Flink) | Rotating Bloom filters per partition, about 12 minutes | Bounded memory at 600K events a second; a false positive only undercounts slightly |
| Batch (Spark) | Exact, by event id, across days with an anti-join | Billing: no event may be dropped by chance |

### Batch: exact

- **Within the day.** Drop duplicates by event id with a fixed tie-break: the earliest receive time, then the collector id. A rerun gives the same answer.
- **Across days.** Anti-join late events against the final verdicts of their serve date. That table is partitioned by serve date, so the join reads one partition. A late copy of an event billed yesterday stops here.
- **Retention.** Keep ids at least as long as the longest lateness you accept. Nothing older than the ids you keep can be deduplicated.

## 5. Late events

Where they come from: mobile apps that queue impressions offline and send them hours later, SDK batching, collector or Kafka backlogs, a slow sink.

What makes them hard:

1. Windows and caps were already decided without them.
2. Billing for their day may be closed.
3. A late impression can land in the middle of a cap order and change which impression is the one too many.
4. After a backlog, catch-up looks like a burst.
5. Late beacons are a fraud vector: replayed old impressions, injected clicks.
6. You cannot wait forever. Every hour of waiting is state held and money delayed.

The design, layer by layer:

| Layer | Rule |
| --- | --- |
| Acceptance bound | Each event type has a maximum lateness: impressions 1 hour, mobile app impressions 24 hours, clicks 1 hour after their impression (assumptions, to set with billing from the measured lateness). Beyond it an event is not billable, marked stale, and the stale rate per source is a signal |
| Online | Count by serve time. The bucket ring drops anything older than its window, so a 2-hour-old event never inflates the current burst. A late impression counts toward a cap only if its serve time is inside the cap window |
| Streaming | Flink windows on serve time, with a watermark and an allowed lateness (10 minutes, assumption). Anything later skips the streaming counts and is left to the batch. Time comes from the event, not from arrival, so catch-up makes no false bursts |
| Batch | Input partitioned by receive hour, so a finished hour of input is never rewritten. Verdicts computed by serve date. Day D's final pass waits a margin (2 hours, assumption) and takes everything received by then with a serve time in D |
| After the final pass | Late events for day D go into a late ledger. The next pass judges them as adjustments to D. Before the month's invoice they simply change D's spend; after it, they become a credit on the next invoice, against the original month, as Google does with invalid activity credits. A closed invoice is never rewritten |

### Final verdicts never change

Late events are judged against the final verdicts, never merged back into them. A late impression whose user and campaign were already at the cap at its serve time is over the cap. Otherwise it is billable and takes a free slot. It never displaces an impression that was already final.

Without that rule, one late event could ripple through a day of cap decisions and reverse charges already billed. With it, every late event is one decision, and every final verdict is stable.

## 6. What to watch

| Metric | What it tells you |
| --- | --- |
| Duplicate rate by source and by collector | A jump is usually a broken SDK release or an attack |
| Lateness at p50, p99 and p99.9, by platform | Where to set the acceptance bounds, from data rather than guesses |
| Share beyond the bound, by source | Offline-heavy apps, or replayed traffic |
| Late ledger volume after close | If it grows, the final pass's margin is too short |

## 7. Limits

- Ids are only as good as the token. Traffic that never went through the ad server, such as some third-party beacons, has no signed id and can only be deduplicated by a hash of its fields.
- The acceptance bound trades billable late impressions for predictability. A bound set too tight gives away real offline impressions.
- Online cap deduplication covers capped pairs only. Duplicates still inflate online burst counts slightly.

## What to do on Monday

Measure lateness, receive time minus serve time, by platform for one day. If you cannot, because your events carry no trustworthy serve time, that is the first fix: you cannot bound, bucket or deduplicate late events without it.

## Sources

- Kafka, producer configs (`enable.idempotence`): https://kafka.apache.org/44/configuration/producer-configs/
- Burton H. Bloom, Space/time trade-offs in hash coding with allowable errors (1970): https://doi.org/10.1145/362686.362692
- Apache Flink, Timely Stream Processing (event time, watermarks, lateness): https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/
