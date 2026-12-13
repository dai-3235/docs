---
title: "Post filter: exact counts from stored events, before billing"
description: "The offline half of the ad event filter: a Flink job that feeds the fast paths and reports, and a Spark pass over S3 that produces exact counts, caps and the billable set."
draft: false
sidebar:
  label: Post filter
  order: 5
---

The [online filter](../online-filter/) decides in milliseconds from one batch, and it is allowed to be a little wrong. The post filter decides again from every stored event, with hindsight, and it is not. Its batch pass produces the set billing charges for. Its streaming job, in Flink, feeds what it learns back to the fast paths within a minute and gives advertisers provisional numbers within minutes.

## 1. Two jobs, one input

```mermaid
flowchart LR
  IN["Ingestion Service"] -- "3" --> K["Kafka<br/>labelled events, keyed by user"]
  K -- "4" --> FL["Flink<br/>streaming job"]
  K -- "8" --> S3["S3<br/>columnar files, by receive hour"]
  S3 -- "9" --> SP["Spark Jobs<br/>batch pass"]
  FL -- "5: capped pairs, spend" --> R["Redis"]
  FL -- "6: features" --> ML["ML Service"]
  FL -- "7: provisional" --> OL["OLAP"]
  FL --> FT["Flags<br/>compacted topic"]
  SP -- "10: final" --> OL
  SP -- "11: daily spend, credits" --> PG["PostgreSQL<br/>billing ledger"]
  SP --> FT
```

The numbers are the steps of the [high level design](../overview/#3-high-level-design).

| | Streaming job | Batch pass |
| --- | --- | --- |
| Purpose | Find keys over long-window thresholds, and capped user and campaign pairs, fast enough to stop them online | Decide every event's final verdict, exactly, and finalise each day's spend |
| Reads | The labelled events topic, seconds behind (step 4) | S3: hourly partitions, plus the previous day for 24-hour windows (step 9) |
| Exactness | At least once; a duplicate can flag a key slightly early | Exact: distinct event ids, ordered by serve time and event id |
| Output | Capped pairs and campaign spend into Redis (5), real-time features to the ML Service (6), provisional aggregates to OLAP (7), flags to the [feedback loop](../feedback-and-lists/) | Final verdicts to S3, final aggregates to OLAP (10), daily spend, disclosures and credits to PostgreSQL (11), findings for the feedback loop |
| Runs | Always | Hourly, provisional; then a final daily pass |

Why both: the streaming job alone cannot be the billing truth without exactly-once machinery and a recount story, and the batch pass alone is hours too slow to protect the online filter. Each is simple because the other exists.

## 2. The streaming job

Flink, reading the labelled events topic.

- **What it counts.** Events the online filter judged valid or partial, per user, IP, device and ad, in 60 one-minute and 24 one-hour buckets, up to the longest window, 24 hours. Events already judged invalid are skipped: they are already stopped, and the hottest keys are nearly always among them.
- **Combine before the shuffle.** The topic is keyed by user. Counting by IP, device and ad needs a `keyBy` on `(dimension, key)`, four records per event. Each task pre-aggregates per key per minute before the shuffle, so a hot key sends one record a minute per task, not one per event.
- **State.** The RocksDB state backend with incremental checkpoints to S3 every minute (assumption). Twenty-four hours of state cannot be rebuilt by replay in any useful time; a restart restores the last checkpoint and replays a minute of Kafka.
- **Count by serve time, with a watermark.** Event time is the signed serve time, with a bounded out-of-orderness watermark. After a lag, the job drains a backlog in seconds; counted by arrival time, every key would look like an attack. Events later than the allowed lateness are left to the batch.
- **Deduplicate locally.** Copies of one event share a user, so they land on the same subtask; rotating Bloom filters per subtask drop them ([late events and dedupe](../late-events/)).
- **Capped pairs, into Redis.** Per user, the last N impression times per capped campaign. When a pair reaches its cap, the job writes it into the user's cap hash in Redis, with the time the oldest counted impression leaves the window (step 5). That is what restores caps after a Redis shard loses its data, and what corrects the online count after retries.
- **Spend for pacing.** Per campaign, the price of each valid billable event, taken from the ad server's auction log joined by impression id, summed every second and added to the campaign's spend counter in Redis (step 5). [Budget pacing](../../ads-system/pacing/) reads it from there.
- **Reports and features.** Per-minute aggregates by campaign go to OLAP as provisional rows (step 7); recent engagement per user and action rates per ad go to the ML Service as features (step 6).
- **Sinks are idempotent, not transactional.** Redis writes set absolute values per window, OLAP rows are keyed by campaign and minute, so a replay after a restart overwrites rather than adds. That is cheaper than exactly-once sinks, and the batch is the billing truth anyway.

## 3. The batch pass

Spark over S3. A sink writes every labelled event from Kafka to S3 as columnar files, partitioned by hour of receive time (step 8), so a finished hour is never rewritten.

Each pass runs the same steps over its hours:

1. **Deduplicate** by event id, keeping the earliest receive time. A retried batch and a collector that stored an event twice both disappear here, and late copies are anti-joined against earlier days' final verdicts.
2. **General invalid traffic again**, with the newest lists. An IP range added to the data centre list at noon also removes the morning's events from that range. Each removal records the list version that caught it.
3. **Long-window counts**, exact, up to 24 hours, by user, IP, device and ad. The previous day's last 24 hours come from a small carry-over table, not a rescan.
4. **Sophisticated invalid traffic.** Patterns no single call can see: many users on one device, one user hopping between distant locations in minutes, clicks without a preceding impression, click timing too regular for a person, installs from device farms. These are models and joins over the whole day, which is why they live here.
5. **Frequency caps, exactly.** Logged-out impressions are keyed by device, as online, and skipped when there is neither a user nor a device. For each user and campaign, order the valid impressions by serve time, then event id, and number them within the window. Every impression past N is valid but not billable. The order is fixed by data, so a rerun gives the same answer.
6. **Write final verdicts**, one row per event with its reason and the rule and list versions, back to S3. Then write final aggregates to OLAP, replacing the provisional rows for the same campaign and hour (step 10), and each day's spend, disclosure totals and credits to the PostgreSQL billing ledger (step 11).

The hourly pass gives provisional numbers for reports. Budget pacing does not wait for it: it steers on a streaming spend counter, seconds behind, and the batch passes correct spend afterwards. The final daily pass runs after a margin for pipeline lag (2 hours, assumption) and finalises the day's spend (by 06:00 the next day, target). Its verdicts replace the online ones for billing, and they never change afterwards: events that arrive later go to a late ledger and are judged against them ([late events and dedupe](../late-events/)).

### How billing actually closes

Ads billing runs on two clocks, and neither is a daily close:

- **Charging is continuous, on provisional spend.** Meta, for example, charges a card each time spend reaches a billing threshold, and again on the monthly bill date for the rest. Those charges are taken from spend that is not final yet.
- **The invoice is the close.** Advertisers on invoicing get one invoice a month; Meta's are due 30 days after issue.

Google describes how invalid traffic fits around that close, and this design follows it: invalid traffic found before the month ends is removed from billing and reports, so nothing needs refunding; invalid traffic found after the month's invoice comes back as an invalid activity credit in the next billing cycle, listed against the original month. So the daily final pass is a deadline for clean daily spend, the monthly invoice is the hard close, and the late ledger turns into credits on the next invoice.

Steps 2 to 4 run before step 5, so only valid impressions count toward a cap. A flag-based online rejection is not taken on trust either: the batch judges every event again from its own fields, so a false online flag costs revenue online but not in the final billable set.

## 4. Where the online and offline answers differ

Every difference between the online verdict and the final one is a measurement of the online filter.

| Difference | Usual cause | What to do |
| --- | --- | --- |
| Online valid, final invalid | Sophisticated traffic, or a list or flag the online filter did not have yet | Expected. The delay before the online filter learned it is the number to shrink ([feedback loop](../feedback-and-lists/)) |
| Online over cap, final billable | A retry double-counted online | Watch the rate; it should be tiny |
| Online billable, final over cap | A Redis failover, or a late impression | Watch the rate per Redis shard |
| Online invalid, final valid | A false flag or a bad list entry | The most expensive kind. Alert on it, by rule and list version |

## 5. Sizing

With assumed costs to replace by measurement:

| Job | Load | Cost (assumption) | Size |
| --- | --- | --- | --- |
| Streaming job | 600K events/s; about 400K valid impressions/s for caps | 20 µs per event across all four dimensions, 10 µs per impression for caps; 16 cores at 100% | 8 task managers × 4 vCPU at 50%, 8 GiB, 50 GB local SSD; 256 Kafka partitions |
| Long-window state | 500 million keys, 10% full, about 450 bytes per full key | | about 51 GB in RocksDB, checkpointed incrementally to S3 |
| Batch, final daily pass | About 26 billion events a day, at an average of half the peak | 20 µs of CPU per event | About 150 cores to finish in 2 hours with headroom |

Partitions and Flink's maximum parallelism are the things sized up front. Adding Kafka partitions changes which partition holds each user, and Flink can only rescale up to its maximum parallelism, so start with 256 partitions and a maximum parallelism of 1,024.

## 6. What goes wrong in production

| Problem | What you see | What the design does |
| --- | --- | --- |
| Streaming job falls behind | Flags arrive late; attacks run longer online | Alert on lag in minutes against the feedback target. Billing is not affected |
| Catch-up false positives | A backlog drained in seconds looks like a burst | Count by serve time only |
| Slow restarts | Each deploy or failure restores state and stalls flags | Incremental checkpoints, local recovery from task managers' disks, deploys from a savepoint |
| Final pass late | Threshold charges and reports run on provisional numbers for longer; near month end, the invoice is at risk | Alert on the pass's start and progress against its deadline; size for the worst day, not the average |
| A bad list version | The batch removes real traffic in bulk | Final verdicts keep the list version, so a rerun with the fixed list restores them; after the invoice, they come back as a credit |

## 7. Limits

- Sophisticated invalid traffic found in the final pass was served online all day. The feedback loop shortens the next attack, not this one.
- The streaming job's flags can be early after duplicates, and they expire rather than being reviewed one by one.
- The carry-over table makes the 24-hour window depend on the previous day's pass finishing.

## Open questions

- Is the invoice monthly, and how many days into the next month is it cut?
- Which sophisticated patterns matter most for this traffic? Section 3 lists common ones, not a decided set.

## What to do on Monday

Join a day of online verdicts to the final ones and count the four kinds of difference in section 4, by rule. That table tells you where the online filter is weakest, and it costs one query.

## Sources

- Apache Flink, State Backends (RocksDB, incremental checkpoints): https://nightlies.apache.org/flink/flink-docs-stable/docs/ops/state/state_backends/
- Apache Flink, Timely Stream Processing (event time and watermarks): https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/
- Netflix, Netflix's Distributed Counter Abstraction (rejected designs for durable counts): https://netflixtechblog.com/netflixs-distributed-counter-abstraction-8d0c45eb66b2
- Google Ads Help, About invalid traffic (removed before the month ends, credited after): https://support.google.com/google-ads/answer/11182074
- Google Ads Help, Late invalid traffic credits invoice display settings: https://support.google.com/google-ads/answer/15694132
- Meta Business Help, When you'll pay for ads (billing threshold, monthly bill date): https://www.facebook.com/business/help/105373712886516
- Meta Business Help, About monthly invoicing: https://www.facebook.com/business/help/2086865811541431
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020), SIVT removed downstream: https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
