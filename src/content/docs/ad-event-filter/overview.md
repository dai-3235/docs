---
title: "Ad event filter: system overview"
description: "A system design for filtering invalid ad traffic at 600K ad requests per second: the online filter, the post filter, the feedback loop between them, and compliance."
draft: false
sidebar:
  label: Overview
  order: 1
---

An advertiser pays for every impression and click, and some of those come from bots, click farms, data centres and scripted accounts. If those events reach billing, the advertiser pays for nothing and stops trusting the numbers. This series designs the system that keeps them out, while ad requests peak at 600,000 a second, with about as many events.

It is a design with labelled targets and assumptions, not a report on a running system. Each page can be walked through on its own in about 45 minutes:

| Page | What it covers |
| --- | --- |
| Overview (this page) | Requirements, the parts and how they fit, what they share |
| [API design](../api-design/) | Every interface: hot-path Thrift calls, topic contracts, rules and list admin APIs, reporting APIs |
| [Online filter](../online-filter/) | The pre-bid filter in the ad server, and a verdict on every event before it reaches the queue: lists, rules, short-window counts and frequency caps |
| [Tuning one pod](../one-pod/) | Kubernetes, Linux threads, the JVM and Finagle, from one pod to a measured pod count |
| [Post filter](../post-filter/) | Counting again from stored events: 24-hour windows, exact frequency caps, sophisticated invalid traffic, the final billable set |
| [Late events and dedupe](../late-events/) | Signed event identity, two clocks, deduplication at every layer, and late events judged against final verdicts |
| [Feedback and lists](../feedback-and-lists/) | How post-filter findings and data centre IP lists reach the pre-bid and online filters within a minute, and what that is worth in quality and revenue |
| [Compliance](../compliance/) | What the MRC and IAB rules require, and which part of the system meets each one |
| [Non-functional requirements](../non-functional/) | Scale, the 40 ms latency budget, SLAs for online and offline services, failover across data centres, and monitoring |

## 1. Purpose and users

The filter exists so that billing and reporting count only events a person plausibly caused, and so the ad server stops spending on bots.

| User | What they need | When |
| --- | --- | --- |
| Event collectors | A verdict on each event in the batch they send | Milliseconds, in the call |
| Ad server | Whether to serve this request at all, and which candidate campaigns this user has reached the cap for | Microseconds in process, plus one call for caps |
| Billing and reporting | The final billable set: invalid traffic removed and frequency caps applied exactly | Daily for spend; monthly for the invoice, with later findings as credits |
| Advertisers and auditors | Invalid traffic totals, and how each kind was detected | With the campaign report |
| Integrity analysts | Rule and list changes that go live without a deploy, and the counts behind a decision | Minutes |

## 2. Requirements

The 600K figure is ad requests per second at peak, with events at about the same rate. Every other figure is a target or an assumption. [Non-functional requirements](../non-functional/) works through scale, latency, SLAs, failover and monitoring in detail.

### Functional requirements

1. Before an ad is chosen, refuse requests from known invalid sources, and leave out campaigns the user has reached the cap for.
2. Return a verdict for every event inside the collector's call: valid, invalid with the rule that fired, or valid but over a frequency cap.
3. Filter general invalid traffic online with lists and parameter checks: data centre IPs, known spiders and bots, non-browser user agents, blocked sources.
4. Count events per key (user, IP, device, ad) in short windows inside the call, and impressions per user and campaign against frequency caps.
5. Count again from stored events: windows up to 24 hours, exact frequency caps, and sophisticated invalid traffic that needs more data than one call has.
6. Feed post-filter findings back to the pre-bid and online filters, and update reference lists such as data centre IPs, within a minute.
7. Finalise each day's billable set and the invalid traffic disclosures by the next morning, and turn anything found after the monthly invoice into a credit on the next one.

### Non-functional requirements

| Quality | Target | Why it matters |
| --- | --- | --- |
| Throughput | 600K ad requests and about 600K events per second at peak, at no more than 50% CPU | The other half is for attack surges and a lost data centre |
| Pre-bid latency | Microseconds for lists and flags; p99 under 10 ms for the cap check (target) | It spends from the ad server's own deadline |
| Online verdict latency | p99 under 40 ms per batch (target) | The collector is holding the events |
| Availability | 99.99% for the pre-bid and online filters, which fail open; the final batch pass done by its daily deadline on 99.9% of days (targets) | Serving must never stop for filtering; the invoice must never be cut from provisional numbers |
| Online independence | No queue, database or remote store on the verdict path | A slow dependency must never slow the call |
| Feedback delay | A post-filter flag or a list change enforced pre-bid and online within 1 minute (target) | Attacks shift faster than batch jobs run |
| Billing accuracy | No invalid or over-cap event billed; no valid event dropped because of a duplicate | Both are billing errors |
| Auditability | Every verdict names its rule and the rule and list versions | An MRC audit asks for it, and so does an advertiser's dispute |

### Out of scope

Machine-learned models in detail, account-level spam enforcement, refunds to advertisers, and the dashboards analysts use.

## 3. The system in one picture

```mermaid
flowchart LR
  RQ["Ad request"] --> PB["Pre-bid filter<br/>in the ad server process"]
  PB -- "checkCaps" --> CS["Counting service<br/>in memory"]
  PB -- "ad served" --> EC["Event collectors"]
  EC -- "filterEvents" --> ON["Online filter<br/>Finatra, in memory"]
  ON -- "short windows and caps,<br/>routed by key" --> CS
  ON -- "verdicts" --> EC
  EC --> ES["Stored events<br/>Kafka, then the event store"]
  ES --> ST["Post filter, streaming<br/>minutes behind"]
  ES --> BA["Post filter, batch<br/>finalises daily spend"]
  BA --> BI["Billing and reporting"]
  ST --> FB["Feedback: flags and capped pairs"]
  BA --> FB
  LS["List service<br/>data centre IPs, bots, blocklists"] --> FB
  FB -. "within a minute,<br/>off the verdict path" .-> PB
  FB -.-> ON
  FB -.-> CS
```

Three ideas carry the design:

1. **Three filters, in time order.** The pre-bid filter runs on the ad request, before an ad is chosen, so an invalid request never becomes an event. The [online filter](../online-filter/) judges every event before it reaches the queue. The [post filter](../post-filter/) judges every stored event again, with hindsight, and is the only one billing relies on.
2. **The fast paths touch nothing but memory and one routed call.** The pre-bid filter and the online filter hold lists, flags and rules in process. Frequency caps are the one thing kept elsewhere, in the counting service, because they are state per user. Kafka, the event store and the list sources all sit behind them.
3. **A loop, not a wall.** Whatever the post filter learns, a key over a 24-hour threshold, a capped user and campaign pair, a new data centre range, comes back as data within a minute. The next request from that source is refused before an ad is spent on it.

## 4. The three filters side by side

| | Pre-bid filter | Online event filter | Post filter |
| --- | --- | --- | --- |
| Runs | In the ad server, on the ad request | In front of the queue, on each event batch | On stored events: streaming, then batch |
| Sees | One request, plus lists and flags | One batch, plus lists and flags | Every event, in order, with hindsight |
| Answers within | Microseconds, plus one cap call | Milliseconds, inside the call | Minutes (streaming), hours (batch) |
| Stops | Known invalid sources, confirmed flags, campaigns at their cap | General invalid traffic, bursts, impressions over a cap | Sophisticated invalid traffic, long-window patterns, exact cap overruns |
| Mistakes it may make | A false block costs a real impression | Double counts on retries; counts lost on a restart | None in the final batch; the streaming job may be slightly off |
| Final for | Whether an ad is served | The verdict stored with the event | Billing and disclosures |

Each later filter catches what the earlier one missed, and the feedback loop moves what it catches earlier. Anything stopped pre-bid costs nothing: no ad served, no event, nothing to remove later.

The split is also what the MRC rules expect: general invalid traffic removed before anything is reported or billed, and sophisticated invalid traffic allowed to be found later and removed downstream. [Compliance](../compliance/) maps each rule to a part.

## 5. What the parts share

| Shared thing | Contents | Written by |
| --- | --- | --- |
| Labelled event | signed event id, serve time, receive time, user, IP, device, ad, campaign, verdict, rule id, rule and list versions | The collector, after the online verdict |
| Rule set | Versioned rule text and compiled form, on a compacted topic, held whole in every online pod | The rules API |
| Reference lists | Versioned lists on a compacted topic, held whole in every ad server and online pod | The list service |
| Flags and capped pairs | Compacted topics; flags held by every ad server and online pod, capped pairs by the user's counting owner | The post filter |
| Final verdicts | One row per event in the event store | The post filter's batch pass |

There are two clocks, and neither is the client's, which an attacker controls. Serve time, signed into the impression id by the ad server, places an event in its windows and its day. Receive time, set by the collector, says how late it arrived. [Late events and dedupe](../late-events/) explains both.

## 6. The API at a glance

| Operation | Caller to callee | Deadline (target) | Safe to repeat |
| --- | --- | --- | --- |
| `PrebidFilter.check` | Ad server, in process | Microseconds | Yes |
| `checkCaps` | Ad server to counting service | 5 ms, fails open | Yes; read-only |
| `filterEvents` | Collector to online filter | 40 ms p99 | Yes; the post filter counts distinct events |
| `countAndCheck` | Online filter to counting service | 5 ms | No; never retried |
| Rules and list admin | Analysts, over HTTP | Seconds | Yes, by version |
| Invalid traffic reports and verdict lookups | Advertisers and support, over HTTP | Seconds | Yes |

[API design](../api-design/) has the full contracts, the topic schemas and the retry rules.

## 7. How this compares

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

## What to do on Monday

Write down, for each kind of invalid traffic you filter, which filter catches it and how late. Anything only the post filter catches is billed correctly but still served to the attacker until the feedback loop closes. That delay is the number to shrink first.

## Sources

- Netflix, Netflix's Distributed Counter Abstraction: https://netflixtechblog.com/netflixs-distributed-counter-abstraction-8d0c45eb66b2
- Uber, Real-Time Exactly-Once Ad Event Processing with Apache Flink, Kafka, and Pinot: https://www.uber.com/en-US/blog/real-time-exactly-once-ad-event-processing/
- Cloudflare, Counting things, a lot of different things: https://blog.cloudflare.com/counting-things-a-lot-of-different-things/
- Envoy rate limit service README: https://github.com/envoyproxy/ratelimit
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020): https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
