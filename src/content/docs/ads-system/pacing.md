---
title: "Budget pacing: spending a daily budget evenly across three data centres"
description: "How an ads system spends each campaign's daily budget smoothly across the day and three data centres, with a fast spend signal, a stable controller and bounded overspend."
draft: false
sidebar:
  label: Pacing
  order: 6
---

An advertiser with a daily budget wants it spent across the whole day, on the best opportunities, and not a cent more than agreed. Left alone, a good ad spends its whole budget in the first hours and misses the evening. Pacing is the control loop that prevents that. It looks simple and is where most of the system's distributed-systems problems meet: a delayed signal, a global budget spent locally in three data centres, and money already committed that has not been counted yet.

## 1. What pacing promises

- **Smooth.** Spend tracks the day's opportunity, not the clock: more in the evening if that is when the valuable traffic is.
- **Efficient.** Within the budget, win the cheapest results, not the first ones.
- **Bounded.** Never spend past an agreed tolerance, and absorb anything beyond it.

The large platforms state their tolerances publicly. Google lets a campaign spend up to twice its average daily budget on a given day, never charges more than 30.4 times it in a month, and covers any overdelivery beyond those limits itself. Meta's help pages describe bid pacing and budget pacing as one process that adjusts the bid, or which auctions an ad enters, from the budget and time left, and say that, on a day with a partial schedule, it will not spend more than 125% of the highest daily budget in place that day.

## 2. Two levers

| Lever | How it works | Good at | Bad at |
| --- | --- | --- | --- |
| Throttling | Enter only a fraction of eligible auctions | Manual bids, which the platform must not change | Wastes good opportunities: it skips at random |
| Bid multiplier | Multiply every bid by a factor between 0 and 1 | Autobidding: lower bids lose the expensive auctions first, so the cheap results are kept | Needs a bid the platform is allowed to change |

I'd use the multiplier for every autobid campaign and throttling only for manual bids. The multiplier is the efficient one: when a campaign must slow down, it gives up its most expensive auctions, not random ones.

## 3. The control loop

```mermaid
flowchart LR
  AS["Ad servers<br/>auction with multiplier"] -- "impressions and clicks" --> EF["Ingestion service<br/>online filter"]
  AS -- "B: committed spend" --> R
  EF --> K["Kafka"] --> FL["Flink"]
  FL -- "5: confirmed spend,<br/>per campaign" --> R["Redis"]
  R --> PC["Pacing controller<br/>every 10 s"]
  FC["Traffic forecast<br/>per campaign, per hour"] --> PC
  PC -- "multipliers" --> R
  R -- "B: reloaded every few seconds" --> AS
```

1. **Target curve.** From a forecast of the campaign's eligible traffic through the day, the controller knows what share of the budget should be spent by now.
2. **Error.** Target spend so far minus actual spend so far.
3. **Update.** Every 10 seconds (assumption), nudge the multiplier: up when behind, down when ahead, in proportion to the error and its running sum.
4. **Publish.** New multipliers are written to Redis, one hash per data centre; every ad server reloads it every few seconds into memory, and the auction reads them from there. The letters and numbers in the diagram are the steps of the [high level design](../overview/#1-high-level-design). The controller is a small service of its own, not drawn there; it holds no state Redis does not, so it can restart anywhere.

### Where the loop breaks

- **Delay makes it oscillate.** Spend shows up seconds to minutes after the auction that caused it. A controller that reacts hard to a stale error overshoots, then overcorrects. Limit how far the multiplier moves per step, and react to the predicted spend, including what is already committed (below), not only to what has been counted.
- **The spend signal must be fast.** Pacing reads a streaming spend counter built from events the online event filter judged valid, seconds behind. The post filter's hourly and daily passes are far too slow to steer a daily budget; they correct spend afterwards, and invalid traffic they remove is returned to the campaign as remaining budget.
- **Small budgets are coarse.** A campaign that buys a hundred impressions a day cannot be steered by a multiplier every 10 seconds. Pace it by probability over the day instead.
- **Budget changes reset the loop.** When an advertiser changes the budget midday, restart the target curve from the remaining budget and the remaining day. Meta notes the same: after a budget change, the system has to learn the new optimal bid again.

## 4. Committed spend: the overspend near the end

At the moment a campaign's last dollar is spent, hundreds of ad servers have already served impressions that have not been counted yet. If pacing waits for the counter, the campaign overspends by everything in flight: roughly the spend rate times the signal delay.

So the ad server counts spend twice:

- **Committed**, at serve time: the winning price is added to a local counter per campaign the moment the auction is won, and added to the campaign's committed spend in Redis every second (step B).
- **Confirmed**, from events: when the impression or click passes the event filter, and Flink adds its price to the campaign's spend in Redis (step 5). Committed spend whose event never comes, an ad that never rendered, expires after a few minutes.

Pacing steers on committed spend, which is seconds fresher. As the remaining budget approaches what is still in flight, the controller cuts the multiplier steeply, so the last stretch of the budget is approached slowly rather than overrun. What overspend still happens stays inside the tolerance in section 1, and the platform absorbs it.

## 5. One budget, three data centres

The budget is global; spend happens in three data centres, and a user's traffic mostly stays in one. Synchronising every spend across data centres on the serving path is out of the question.

The design: **budget leases.**

1. A global coordinator splits each campaign's remaining daily budget into leases, one per data centre, in proportion to that data centre's forecast traffic for the campaign, keeping a reserve back.
2. Each data centre paces against its own lease, with its own controller, entirely locally.
3. Every minute, the coordinator compares each lease with its actual spend and moves budget from the slow data centres to the fast ones.
4. A data centre that is close to the end of its lease asks for more from the reserve before it runs out.

If a data centre is lost, its unspent lease is reclaimed after a timeout and handed to the others. The worst case is bounded by design: a data centre can never overspend by more than its own lease, and leases near the end of the day are small.

## 6. What to watch

| Metric | What it tells you |
| --- | --- |
| Spend against the target curve, per campaign | Whether pacing is smooth |
| Overspend beyond tolerance, absorbed cost per day | The money the platform gives away to pacing error |
| Budget left unspent at the day's end | Revenue lost to pacing that was too cautious |
| Multiplier volatility | A controller that is oscillating |
| Committed minus confirmed spend | How much is in flight, and whether expiry is working |

## Open questions

- Did campaigns have daily budgets, lifetime budgets, or both?
- In which time zone does a campaign's day start: the advertiser's, or the platform's?
- What overspend tolerance did the platform promise advertisers?

## What to do on Monday

Measure the delay from auction to counted spend, at p50 and p99. Multiply your biggest campaign's peak spend rate by the p99, and you have its worst overspend at budget exhaustion. If that number surprises you, add committed spend before touching the controller.

## Sources

- Google Ads Help, About spending limits: https://support.google.com/google-ads/answer/10486637
- Google Ads Help, About overdelivery and your average daily budget: https://support.google.com/google-ads/answer/1704443
- Meta Business Help, About daily budgets: https://www.facebook.com/business/help/190490051321426
- Meta Business Help, About bid and budget pacing: https://www.facebook.com/business/help/571961726580148
- Meta for Developers, Pacing and scheduling: https://developers.facebook.com/documentation/ads-commerce/marketing-api/bidding/overview/pacing-and-scheduling
