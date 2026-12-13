---
title: "Ad event filter: system overview"
description: "A system design for filtering invalid ad traffic at 600K events per second: the online filter, the post filter, the feedback loop between them, and compliance."
draft: true
sidebar:
  label: Overview
  order: 1
---

An advertiser pays for every impression and click, and some of those come from bots, click farms, data centres and scripted accounts. If those events reach billing, the advertiser pays for nothing and stops trusting the numbers. This series designs the system that keeps them out, while the event stream peaks at 600,000 events per second.

It is a design with labelled targets and assumptions, not a report on a running system. Each page can be walked through on its own in about 45 minutes:

| Page | What it covers |
| --- | --- |
| Overview (this page) | Requirements, the parts and how they fit, what they share |
| [Online filter](../online-filter/) | A verdict on every event inside the call: lists, rules, short-window counts and online frequency caps, with no queue on the path |
| [Tuning one pod](../one-pod/) | Kubernetes, Linux threads, the JVM and Finagle, from one pod to a measured pod count |
| [Post filter](../post-filter/) | Counting again from stored events: 24-hour windows, exact frequency caps, sophisticated invalid traffic, the final billable set |
| [Feedback and lists](../feedback-and-lists/) | How post-filter findings and data centre IP lists reach the online filter within a minute |
| [Compliance](../compliance/) | What the MRC and IAB rules require, and which part of the system meets each one |

## Owner points

- design large scale in social media with 600K qps
- it count should also cover the frequency cap count
- For the counting services and filter, it should have an online filter and a post-filter
- This is a bigger system, so I'd like to post it as a blog split into several system designs

## 1. Purpose and users

Proposal. The filter exists so that billing and reporting count only events a person plausibly caused, and so the ad server stops spending on bots.

| User | What they need | When |
| --- | --- | --- |
| Event collectors | A verdict on each event in the batch they send | Milliseconds, in the call |
| Ad server | Whether this user, IP or device is flagged, before it picks an ad | Milliseconds, in the call |
| Billing and reporting | The final billable set: invalid traffic removed and frequency caps applied exactly | Before billing closes |
| Advertisers and auditors | Invalid traffic totals, and how each kind was detected | With the campaign report |
| Integrity analysts | Rule and list changes that go live without a deploy, and the counts behind a decision | Minutes |

## 2. Requirements

Proposal. The 600K figure is events per second into the online filter. Every other target is a placeholder to confirm or replace.

### Functional requirements

1. Return a verdict for every event inside the collector's call: valid, invalid with the rule that fired, or valid but over a frequency cap.
2. Filter general invalid traffic online with lists and parameter checks: data centre IPs, known spiders and bots, non-browser user agents, blocked sources.
3. Count events per key (user, IP, device, ad) in short windows inside the call, and impressions per user and campaign against frequency caps.
4. Count again from stored events: windows up to 24 hours, exact frequency caps, and sophisticated invalid traffic that needs more data than one call has.
5. Feed post-filter findings back to the online filter, and update reference lists such as data centre IPs, within a minute.
6. Produce the final billable set and the invalid traffic disclosures before billing closes.

### Non-functional requirements

| Quality | Target | Why it matters |
| --- | --- | --- |
| Throughput | 600K events per second at peak, at no more than 50% CPU | The other half is for attack surges |
| Online verdict latency | p99 under 20 ms per batch (target) | The collector is holding the events |
| Online independence | No queue, database or remote store on the verdict path | A slow dependency must never slow the call |
| Feedback delay | A post-filter flag or a list change enforced online within 1 minute (target) | Attacks shift faster than batch jobs run |
| Billing accuracy | No invalid or over-cap event billed; no valid event dropped because of a duplicate | Both are billing errors |
| Auditability | Every verdict names its rule and the rule and list versions | An MRC audit asks for it, and so does an advertiser's dispute |

### Out of scope

Machine-learned models in detail, account-level spam enforcement, refunds to advertisers, and the dashboards analysts use.

## 3. The system in one picture

```mermaid
flowchart LR
  EC["Event collectors"] -- "filterEvents" --> ON["Online filter<br/>Finatra, in memory"]
  ON -- "short windows and caps,<br/>routed by key" --> CS["Counting service<br/>in memory"]
  ON -- "verdicts" --> EC
  EC --> ES["Stored events<br/>Kafka, then the event store"]
  ES --> ST["Post filter, streaming<br/>minutes behind"]
  ES --> BA["Post filter, batch<br/>before billing close"]
  BA --> BI["Billing and reporting"]
  ST --> FB["Feedback: flags and capped pairs"]
  BA --> FB
  LS["List service<br/>data centre IPs, bots, blocklists"] --> FB
  FB -. "within a minute,<br/>off the verdict path" .-> ON
  FB -.-> CS
```

Three ideas carry the design:

1. **Two filters, split by what they can see.** The [online filter](../online-filter/) sees one batch, now, and must answer in milliseconds. The [post filter](../post-filter/) sees every stored event, minutes or hours later, and must be exact. Each does the work that suits its view.
2. **The online path touches nothing but memory and one routed call.** Everything the verdict needs is already in the pod, or one call away in the counting service. Kafka, the event store and the list sources all sit behind it.
3. **A loop, not a wall.** Whatever the post filter learns, a key over a 24-hour threshold, a capped user and campaign pair, a new data centre range, comes back to the online filter as data within a minute. The next event from that source is stopped online.

## 4. The two filters side by side

| | Online filter | Post filter |
| --- | --- | --- |
| Sees | One batch, plus what the feedback loop has pushed | Every stored event, in order, with hindsight |
| Answers within | Milliseconds, inside the call | Minutes (streaming), hours (batch) |
| Counts | Short windows up to 10 minutes; frequency caps, fast and approximate | Windows up to 24 hours; frequency caps exactly |
| Invalid traffic | General: lists and parameter checks | General again with the latest lists, and sophisticated: patterns across users, devices and time |
| Mistakes it may make | Double counts on retries; counts lost on a restart | None in the final batch; the streaming job may be slightly off |
| Final for | The ad server, and the verdict stored with the event | Billing and disclosures |

That split is also what the MRC rules expect: general invalid traffic removed before anything is reported or billed, and sophisticated invalid traffic allowed to be found later and removed downstream. [Compliance](../compliance/) maps each rule to a part.

## 5. What the parts share

| Shared thing | Contents | Written by |
| --- | --- | --- |
| Labelled event | event id, server time, user, IP, device, ad, campaign, verdict, rule id, rule and list versions | The collector, after the online verdict |
| Rule set | Versioned rule text and compiled form, on a compacted topic, held whole in every online pod | The rules API |
| Reference lists | Versioned lists on a compacted topic, held whole in every online pod | The list service |
| Flags and capped pairs | Compacted topics; flags held by every online pod, capped pairs by the user's counting owner | The post filter |
| Final verdicts | One row per event in the event store | The post filter's batch pass |

Server-side time is the only clock. Every window, online or offline, uses the time the collector received the event, never the client's clock, which an attacker controls.

## 6. How this compares

Published systems that count at scale. The "What it does" column uses only what each source states; the last two columns are this design's reading of it.

| System | What it does | What it confirms | What it changes |
| --- | --- | --- | --- |
| Netflix's distributed counter abstraction (2024) | A best-effort counter on EVCache, fast and cheap but unsafe to retry, and an eventually consistent counter that logs every increment as an event keyed by event time and id, rolled up a few seconds behind. For durable counts it weighs and rejects in-memory counting per instance (lost on restart) and Kafka partitioned by key (delays, and no audit or recount once pre-aggregated) | A fast tier and a durable tier that trade accuracy for speed, as the online and post filters do | The online filter's counting is the in-memory design Netflix rejects for durable counts. It can be, because the post filter recounts from stored events, which is Netflix's own answer |
| Uber's ad event processing (2021) | One-minute windows on Flink and Kafka with exactly-once semantics, because double-counted clicks overcharge advertisers. Each aggregate carries a unique id that downstream stores deduplicate on | Billing counts must not double | The post filter's batch pass gets exactness from distinct event ids over stored data, without a streaming exactly-once setup |
| Cloudflare's rate limiting (2017) | Counts inside each data centre, never centrally, with a two-counter sliding-window estimate that was wrong on 0.003% of 400 million requests in their analysis | Count near the traffic; keep decisions in local memory | The online counting service could keep two counters per key instead of 70 buckets when memory becomes the limit |
| Envoy's rate limit service (open source) | Counters in Redis on the request path, an optional local cache of keys already over the limit, and failing open on a missed deadline | Fail open online; remember locally which keys are already over | A shared Redis store is the simpler design at moderate rates. A routed in-memory counting service is only worth it where Redis round trips and hot shards become the limit |

None of them puts an exact, globally consistent count on the request path. They count locally and accept a small error, or count durably and accept delay. This design does both, and lets the durable side correct the fast one.

## Open questions

- Do collectors send batches, and of roughly what size? The [one-pod page](../one-pod/) shows why it matters.
- Do collectors write the labelled events to Kafka, or does something else?
- Which event store did the post filter read from? The draft assumes columnar files on object storage, read by Spark.
- Are frequency caps rolling 24-hour windows or calendar days, and in whose time zone?
- Replace or confirm the targets above and the assumed costs and key counts on each page.

## What to do on Monday

Write down, for each kind of invalid traffic you filter, which filter catches it and how late. Anything only the post filter catches is billed correctly but still served to the attacker until the feedback loop closes. That delay is the number to shrink first.

## Sources

- Netflix, Netflix's Distributed Counter Abstraction: https://netflixtechblog.com/netflixs-distributed-counter-abstraction-8d0c45eb66b2
- Uber, Real-Time Exactly-Once Ad Event Processing with Apache Flink, Kafka, and Pinot: https://www.uber.com/en-US/blog/real-time-exactly-once-ad-event-processing/
- Cloudflare, Counting things, a lot of different things: https://blog.cloudflare.com/counting-things-a-lot-of-different-things/
- Envoy rate limit service README: https://github.com/envoyproxy/ratelimit
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020): https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
