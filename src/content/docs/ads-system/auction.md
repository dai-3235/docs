---
title: "Bidding and the auction: who wins and what they pay"
description: "How advertisers bid in a social feed ads system, how the platform bids for them, who wins the feed's ad slots, what each winner pays, and how the price reaches billing."
draft: true
sidebar:
  label: Bidding and auction
  order: 4
---

The auction is the smallest piece of code in the ad request and the one with the most consequences. It takes the ranked candidates, decides which fill this feed load's slots, and sets what each winner pays. Every advertiser's cost, and the platform's revenue, comes out of these few microseconds.

## Owner points

- ads bidding

## 1. How advertisers bid

Proposal. Most advertisers do not bid per auction. They set a goal and a budget, and the platform bids for them.

| Strategy | Advertiser sets | The platform bids |
| --- | --- | --- |
| Lowest cost | Budget and objective | Whatever wins the most results for the budget |
| Cost cap | Budget and a target average cost per result | To keep the average near the target |
| Bid cap | A maximum bid per auction | Up to the cap, never above |
| Manual | A bid per impression or click | Exactly that |

For the automatic strategies, the bid in each auction is computed: the value of one result to the advertiser, times the predicted chance of that result from [ranking](../ranking/), times a pacing multiplier from [budget pacing](../pacing/). Pacing and bidding are one loop: when a campaign is spending too fast, its multiplier falls and so do its bids.

## 2. Who wins

Proposal. Rank candidates by total value:

> value = bid × predicted chance of the paid-for action + quality adjustment

The quality adjustment subtracts the cost to the person, mostly predicted negative feedback. Then:

1. **Reserve.** Drop anything below a minimum value. An ad that is worth less than the cost of showing an ad at all is not shown.
2. **Fill the slots** in value order, with feed rules: ads not next to each other, at most one ad per advertiser per feed load, nothing from an advertiser the person hid.
3. **Log the auction**: every candidate's value and the reason it won or lost. Winners always; losers sampled, because at 600K auctions a second a full log is enormous.

This is how the large platforms describe their own auctions in public: Meta ranks by a total value built from the bid, the estimated action rate and ad quality, and Google ranks search ads by an Ad Rank built from the bid, quality and context, with thresholds an ad must clear to show at all.

## 3. What the winner pays

The choice is between paying your own bid (first price) and paying what was needed to win (second price, and its multi-slot form, the generalised second price).

I'd use a second-price rule for the platform's own feed auction: each winner pays the minimum value that would still have kept its slot, converted back into its own bid currency. Three reasons:

- **Bidding stays simple.** Advertisers with manual bids can bid what a result is worth to them, without guessing what others bid.
- **Prices are stable.** A first-price auction rewards shading bids down, and the platform's own autobidder would have to learn to shade for every campaign.
- **It is easy to explain.** "You paid what you needed to beat the next ad" survives an advertiser's question; "you paid your bid" invites the next one.

Google describes search ad pricing in these terms: you pay what is minimally required to hold your Ad Rank. Programmatic display moved the other way: Google Ad Manager moved its display and video auctions to first price in 2019, and said explicitly that the change did not affect Search or YouTube. First price fits an open exchange where many outside bidders compete; a platform auctioning its own feed, mostly through its own autobidder, has less reason to.

With autobidding, the rule matters less than it seems: the platform bids for most advertisers, and a good autobidder reaches similar prices under either rule. It matters most for the advertisers who still bid by hand.

## 4. How the price reaches billing

The price is set at serve time, but the charge happens later, on the event the advertiser pays for: the impression rendering, or the click.

- The auction writes the price, against the signed impression id, into the auction log. The client never carries a price, so it cannot change one.
- When the impression or click arrives and passes the [event filter](../../ad-event-filter/online-filter/), its spend is the logged price, joined by impression id.
- The streaming spend counter feeds [pacing](../pacing/) within seconds. The post filter's final verdicts decide what is finally billed.

For advertisers who optimise for an outcome but pay per impression, the price per impression is the outcome price times the predicted chance, which is exactly why [calibration](../ranking/) is a billing concern and not only a modelling one.

## 5. Where it breaks

| Problem | What happens | What the design does |
| --- | --- | --- |
| Miscalibrated predictions | One campaign overpays per result, another starves | Calibration per segment, predicted over observed watched per campaign |
| A budget-limited campaign bids its full value | It spends its budget by noon and misses the evening | The pacing multiplier lowers its bids early ([budget pacing](../pacing/)) |
| Thin auctions | One candidate, so second price falls to the reserve | Reserve prices set per surface and market from data |
| An advertiser disputes a charge | Nobody can say why the ad won at that price | The auction log keeps the value, the runner-up and the price for every winner |

## Open questions

- Did advertisers pay per impression, per click, or per outcome, and in what mix?
- Was there a reserve price, and how was it set?

## What to do on Monday

Pick ten winning impressions from yesterday and reconstruct each price from the auction log alone. If you cannot, you cannot answer an advertiser's dispute either, and that is the gap to close first.

## Sources

- Meta, Facebook ad auctions explained: https://www.facebook.com/business/ads/ad-auction
- Google Ads Help, About Ad Rank: https://support.google.com/google-ads/answer/1722122
- Google Ads Help, Actual cost-per-click (CPC): https://support.google.com/google-ads/answer/6297
- Google, Simplifying programmatic: first price auctions for Google Ad Manager: https://blog.google/products/admanager/simplifying-programmatic-first-price-auctions-google-ad-manager/
