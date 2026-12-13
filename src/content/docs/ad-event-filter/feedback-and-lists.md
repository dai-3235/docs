---
title: "Feedback loop and reference lists"
description: "How post-filter findings and reference lists such as data centre IP ranges reach every online filter pod within a minute, safely, and without touching the verdict path."
draft: false
sidebar:
  label: Feedback and lists
  order: 7
---

The [post filter](../post-filter/) finds what the fast filters could not see: a key over a 24-hour threshold, a capped user and campaign pair, a new range of data centre addresses. Each finding is worth more the sooner the [pre-bid and online filters](../online-filter/) act on it, because until then the source is still being served ads. This page is how findings and reference lists reach every ad server and online pod within a minute, how to stop a bad list from blocking real users, and what the loop is worth in quality and revenue.

## 1. What flows back

```mermaid
flowchart LR
  ST["Post filter, streaming"] --> FL["Flags<br/>compacted topic"]
  ST --> CP["Capped pairs<br/>compacted topic, keyed by user"]
  BA["Post filter, batch"] --> LS["List service"]
  EXT["Industry and cloud lists"] --> LS
  AN["Analysts"] --> LS
  LS --> LT["Lists<br/>compacted topic, versioned"]
  FL --> AS["Every ad server<br/>pre-bid filter"]
  LT --> AS
  FL --> ON["Every online filter pod<br/>background thread"]
  LT --> ON
  CP --> CS["Counting service<br/>owner of each user"]
```

| What | From | To | Delay (target) |
| --- | --- | --- | --- |
| Flag: a user, IP or device over a long-window threshold | Streaming job | Every online pod; every ad server, for general flags | Under a minute |
| Capped pair: a user and campaign at the cap, until a time | Streaming job | The counting instance that owns the user, which answers the ad server's `checkCaps` | Under a minute |
| New invalid sources found in the batch pass: data centre ranges, device farm ids, bad apps or sites | Batch pass, via the list service | Every ad server and online pod | The next list version after the pass |
| Reference lists: data centre IPs, spiders and bots, blocked sources | Industry and cloud providers, via the list service | Every ad server and online pod | Under a minute after the list service takes a new version |

Flags are many, short-lived and machine-made, so they go straight from the streaming job to the pods that use them. Lists are fewer, long-lived and partly from outside, so they go through one service that can check them first. That difference decides almost everything below.

## 2. Data centre IPs, kept current

The sources:

- **Cloud providers' published ranges.** AWS publishes its ranges as a JSON file with notifications on every change. Google publishes its cloud ranges as a JSON file. Microsoft publishes Azure ranges as a downloadable file updated weekly. The MRC rules make filtering invalid traffic from the three largest hosting providers the minimum ([compliance](../compliance/)).
- **TAG's Data Center IP list.** Monthly, in CIDR form, for members of TAG's Certified Against Fraud program. TAG says it is not meant to be a complete blocklist, and the MRC notes it leaves out mixed data centre addresses.
- **The batch pass's own findings.** Ranges whose traffic behaves like machines across many campaigns.
- **Analysts.** With a reason and an expiry on every entry.

"Real time" here means the list service reacts to a change notification or a poll within a minute, and the online pods have the new version a few seconds later. The lists themselves change daily or monthly; what must be fast is the path, so that an analyst's emergency entry or a provider's new range is live in a minute.

## 3. The list service

A small Finatra HTTP service with one job: turn many sources into one versioned list per kind, checked before it ships.

1. **Fetch** every source on its own schedule or notification, and keep the raw copy with its time.
2. **Merge** into one set per kind, with the source of every entry. Apply exceptions, entries that must never be blocked, last.
3. **Diff and shadow.** Compare the new version with the live one, and evaluate it against a sample of the last hour's events. If it would change the verdict on more than 0.5% of traffic (assumption), or touch an address range on the protected list, hold it for an analyst.
4. **Publish** the version on a compacted topic, as a manifest plus chunks, so a new pod can load the whole current list from the topic alone.
5. **Record** who approved which version and why. The MRC rules ask for exactly this kind of change control.

The protected list matters most. A mobile carrier's shared NAT addresses, a large corporate proxy, a privacy relay: real people behind one address that a careless list can block in one version. The MRC rules require exception strings and an effort to minimise false positives for this reason.

## 4. In the ad server and online pods

The ad servers and the online filter pods load lists and flags the same way, through one shared library. One background thread per pod reads the flags and lists topics. Nothing on the verdict path waits for it.

- **IP ranges** are compiled into sorted, non-overlapping arrays of range starts and ends, IPv4 as `long`s and IPv6 as pairs of `long`s. A lookup is a binary search: a few hundred thousand ranges take under 20 comparisons.
- **User agent patterns** are compiled into one matcher that checks all patterns in a single pass over the string.
- **Swap whole.** The compiled list goes behind one `volatile` reference. A batch reads the reference once, so it is judged by exactly one version, and every verdict records that version.
- **Flags** go into the flag set, a `ConcurrentHashMap` with this thread as its only writer, with expiry checked on read.
- **Readiness.** A new pod is not ready until it has loaded the current version of every list and caught up on flags.

The counting service does the same for capped pairs, keeping only the users it owns. Each counting instance reads the whole capped-pairs topic and drops what is not its own, which is cheap at the rate pairs reach their caps, and simpler than a topic per instance that would have to change on every reshard.

## 5. Flags without flapping

| Problem | What the design does |
| --- | --- |
| A flag expires, the bot resumes, gets flagged again, repeats | Each repeat flag on the same key doubles its expiry, up to 24 hours |
| A botnet floods the flag set | Cap the flag set per pod, keep the highest-scoring keys, alert well before the cap |
| A duplicate in the stream flags a key early | Flags expire; the batch pass judges every event again, so a false flag costs serving, not billing |
| Sophisticated detection is reverse-engineered | Findings that would reveal how they were found are applied silently: the event is accepted and not billed, rather than blocked before the ad is served |

The last row comes from the MRC rules: blocking up front tells the source it was caught, and detection that is visible stops working. An online verdict is invisible to the traffic source; a pre-bid refusal is not. So every flag carries a class, general or sophisticated. The event filters use both; the pre-bid filter in the ad server uses only general flags.

## 6. What the loop is worth: quality and revenue

Every invalid event the post filter finds was served first. The loop's value is moving each kind of finding earlier, ideally all the way to the pre-bid filter, where stopping it costs nothing.

| Where it is caught | What it costs |
| --- | --- |
| Pre-bid | Nothing. No ad is served, so no slot is used, no event is stored and nothing is removed later |
| Online event filter | The ad slot. The ad was served to an invalid source and the slot earned nothing |
| Post filter | The slot, and if the event was billed provisionally, a refund or credit later |

Where the revenue comes from:

- **Slots go to campaigns that can be billed.** Without a pre-bid cap check, an impression over a cap is served and then marked not billable. With it, that slot goes to another campaign that can pay for it. This is the most direct gain.
- **Advertiser budget reaches real people.** Less invalid traffic means better results per dollar for advertisers, which supports what they are willing to pay, and fewer refunds and disputes.
- **Compliance stays sellable.** Buyers that require MRC or TAG practices can keep buying ([compliance](../compliance/)).
- **False blocks are found and undone.** The same loop measures the other direction: events the fast filters refused that the batch pass judges valid. Each one was a real impression given up. Watch them by rule and list version and roll back a bad version within minutes, because a false block is the most expensive mistake the system can make.

Two numbers measure the loop, both from joining the fast filters' decisions to the batch pass's final verdicts:

1. **Pre-bid catch rate.** Of all the traffic the batch pass finally judges invalid, the share the pre-bid filter had already refused. The loop's job is to raise it.
2. **False block rate.** Of everything the fast filters refused, the share the batch pass judges valid. This is the limit on how far the catch rate can be pushed.

## 7. The API

| Operation | Who | Input | Result |
| --- | --- | --- | --- |
| `POST /lists/{kind}/entries` | Analyst | entries, reason, expiry | a pending version |
| `GET /lists/{kind}/versions/{v}/diff` | Analyst | version | changed entries and shadow results |
| `POST /lists/{kind}/versions/{v}/approve` | Analyst | version | published version |
| `POST /lists/{kind}/rollback` | Analyst | target version | published version |

The rules API and every other interface are on the [API design](../api-design/) page.

## 8. Limits

- A finding is only as fast as the job that makes it. The batch pass's findings reach the online filter hours after the traffic.
- The shadow check sees the last hour. A list entry that only hurts at another time of day gets through.
- The flag set is bounded; in a very large attack the lowest-scoring flagged keys are dropped and caught only by the post filter.

## What to do on Monday

Put an age on every list and flag set your online filter holds, and alert on age, not on feed errors. A feed that fails loudly is fixed in an hour; a feed that silently stopped updating last week is found by an advertiser.

## Sources

- AWS, AWS IP address ranges: https://docs.aws.amazon.com/vpc/latest/userguide/aws-ip-ranges.html
- Google Cloud IP ranges (JSON): https://www.gstatic.com/ipranges/cloud.json
- Microsoft, Azure service tags overview (weekly downloadable file): https://learn.microsoft.com/en-us/azure/virtual-network/service-tags-overview
- TAG, anti-fraud and the Data Center IP list: https://www.tagtoday.net/fraud
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020): https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
- Kafka, design (log compaction): https://kafka.apache.org/44/design/design/
