---
title: "Ads system end to end: overview"
description: "An end-to-end ads system for a social media feed at 600K ad requests per second: targeting, ranking, the auction and pacing, and how they meet the event filter."
draft: true
sidebar:
  label: Overview
  order: 1
---

Every time someone scrolls a social feed, the feed asks the ads system for a few ads to place between posts. In under a tenth of a second the system has to pick, from millions of live ads, the few that are allowed to show to this person, are worth the most to them and to the advertisers, fit what each advertiser still has left to spend, and are priced fairly. This section walks through that request from start to finish. It is a design with labelled targets and assumptions, not a report on a running system.

| Page | What it covers |
| --- | --- |
| Overview (this page) | The request journey, the funnel, the latency budget, and where the [ad event filter](../../ad-event-filter/overview/) comes in |
| [Targeting and retrieval](../targeting/) | Who each ad may reach, and how millions of ads become a few thousand candidates in milliseconds |
| [Ranking](../ranking/) | Predicting how likely this person is to act on each candidate, and turning that into a value |
| [Bidding and the auction](../auction/) | How advertisers bid, who wins the slots, and what they pay |
| [Budget pacing](../pacing/) | Spending each daily budget evenly, across three data centres, without overspending |

## Owner points

- i think we also need to think about how the ads ranking working, ads bidding, ads selection, ads targeting , as well as the ads pacing .
- i think we should create a new post to walk through the end to end ads system in social media platform.

## 1. The request journey

Proposal.

```mermaid
sequenceDiagram
  participant FS as Feed service
  participant AS as Ad server
  participant CS as Counting service
  participant FT as Feature store
  participant RK as Ranking models
  FS->>AS: Ads for this user, this feed load (slots)
  AS->>AS: Pre-bid filter: lists and flags, in process
  AS->>FT: User features, one call
  AS->>AS: Targeting and retrieval from the in-memory ad index
  AS->>CS: checkCaps for the candidates
  AS->>AS: Drop capped, out-of-budget and paused ads
  AS->>RK: Light ranking, then heavy ranking
  AS->>AS: Auction with pacing multipliers, then ad load and spacing
  AS-->>FS: Winning ads with signed impression ids and prices
```

After the response, the ads that render send impression and click events. Those go through the [online event filter](../../ad-event-filter/online-filter/), feed a streaming spend counter for [pacing](../pacing/), and land in the event store, where the [post filter](../../ad-event-filter/post-filter/) finalises each day's spend. The final verdicts are also the labels the ranking models learn from, so invalid traffic is kept out of training as well as out of billing.

## 2. The funnel

Each stage is cheaper per ad than the next, so each one cuts the list down before the expensive work starts.

| Stage | Ads in | Ads out | Cost per ad | Where |
| --- | --- | --- | --- | --- |
| Live ads | about 10 million (assumption) | | | The ad index |
| Targeting and retrieval | 10 million | about 2,000 | Microseconds, an index lookup | Ad server memory |
| Eligibility: budget, pacing, caps, policy | 2,000 | about 1,500 | One cap call for all of them | Ad server, counting service |
| Light ranking | 1,500 | about 200 | Microseconds, a small model on CPU | Ad server |
| Heavy ranking | 200 | about 200 scored | Tens of microseconds of accelerator time | Ranking service |
| Auction | 200 | the slots in this feed load, usually 1 to 3 | Microseconds | Ad server |

The numbers are placeholders. What matters is the shape: the heavy model sees a few hundred ads, never thousands.

## 3. The latency budget

Proposal: the ad server answers the feed service within 100 ms at p99 (target). The feed renders without ads if it does not, so a late answer is lost revenue, not an error.

| Step | p99 budget |
| --- | --- |
| Pre-bid filter: lists and flags in process | under 1 ms |
| User features, one feature store call | 5 ms |
| Targeting and retrieval | 10 ms |
| Eligibility, with `checkCaps` (5 ms timeout, fails open) | 5 ms |
| Light ranking | 10 ms |
| Heavy ranking | 30 ms |
| Auction, pacing, ad load and spacing | 2 ms |
| Build the response, sign impression ids | 3 ms |
| Total | 66 ms, leaving 34 ms of margin |

Two rules keep the tail inside it. Every remote call has a timeout and a fallback: no user features means a model without them, no caps means fail open, a late heavy ranker means the light ranker's order. And the expensive call, heavy ranking, runs once per request on a few hundred ads, batched, never once per ad.

## 4. What the ad server holds, and what it calls

| Data | Where | Updated by | Freshness |
| --- | --- | --- | --- |
| Ad index: targeting, creative, bid settings, status | In memory, every ad server | A change stream from the campaign store | Seconds |
| Lists, flags | In memory | The [feedback loop](../../ad-event-filter/feedback-and-lists/) | Under a minute |
| Pacing multipliers per campaign | In memory | The pacing controller, on the same kind of subscription | Seconds |
| Light ranking model | In memory | Model releases | Hours to days |
| User features | Feature store, one call | Streaming and batch jobs | Seconds to a day |
| Frequency caps | Counting service, one call | The online event filter | Seconds |
| Heavy ranking | Ranking service, one call | Model releases | Hours to days |

The pattern from the event filter holds here too: whatever can be pushed is pushed and held in memory, and the request makes as few remote calls as it can, each with a timeout and a fallback.

## 5. Scale

At 600K ad requests per second, the heavy ranker is the big number: 600K requests times about 200 ads is 120 million predictions a second. That is why it runs on accelerators, batches a request's ads into one call, and why the light ranker earns its place by keeping that 200 from becoming 2,000. Everything else in the request is memory lookups and small CPU models, and scales by adding ad servers.

## Open questions

- How many ad slots does a feed load usually have, and how is ad load decided against organic posts?
- What does an advertiser pay for: impressions, clicks, or an optimised outcome such as an install or a purchase?
- Is the 100 ms ad server budget right for the feed's own deadline?

## What to do on Monday

Draw your own funnel as in section 2, with real counts and real cost per ad at each stage. The stage where count times cost is largest is where your money and your tail latency go.

## Sources

- Meta, Facebook ad auctions explained: https://www.facebook.com/business/ads/ad-auction
- Meta, How Meta's ads system matches your ad to the right person at the right time: https://business.meta.com/news/how-metas-ads-system-matches-your-ad-to-the-right-person/
