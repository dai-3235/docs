---
title: "Ranking: predicting what each ad is worth to this person"
description: "How an ads system predicts the chance a person acts on each candidate ad, keeps those predictions calibrated, and turns them into a value the auction can compare."
draft: true
sidebar:
  label: Ranking
  order: 3
---

Retrieval hands over a few thousand ads this person may see. Ranking decides which are worth the slot. It predicts how likely this person is to take the action each advertiser pays for, and the [auction](../auction/) multiplies that prediction by the bid. That multiplication is the whole reason ranking is harder in ads than in a content feed: the prediction is not just an order, it is a price.

## Owner points

- how the ads ranking working

## 1. What is predicted

Proposal.

| Prediction | Meaning | Used when the advertiser optimises for |
| --- | --- | --- |
| pCTR | Chance this person clicks this ad now | Clicks, or as the first step of anything after a click |
| pCVR | Chance of the outcome after a click: an install, a sign-up, a purchase | Conversions |
| Negative feedback | Chance they hide or report it | Every ad, as a cost |

An ad's value in the auction is then, roughly, the bid times the predicted chance of the paid-for action, adjusted by quality. Meta describes its own auction the same way: total value comes from the bid, the estimated action rate and ad quality, and a lower bid often wins when the system predicts a person is more likely to respond.

## 2. Two stages

| Stage | Ads | Model | Budget |
| --- | --- | --- | --- |
| Light ranking | about 1,500 to 200 | Small: a two-tower score or a compact tree model, on the ad server's CPU | 10 ms |
| Heavy ranking | about 200 | Large: deep model with many feature crosses, on accelerators in a ranking service | 30 ms, one batched call per request |

The light stage exists to protect the heavy one. At 600K requests a second, 200 ads is 120 million heavy predictions a second; 2,000 would be ten times that. The light ranker only has to be good enough not to drop an ad the heavy ranker would have put on top, and that is what to measure it on: recall of the heavy ranker's top few, not its own accuracy.

If the heavy call misses its deadline, the request goes on with the light ranker's order. A worse ad is better than no ad.

## 3. Features

| Kind | Examples | Freshness |
| --- | --- | --- |
| Person | interests, recent engagement, embeddings of recent history | Seconds to a day, from the feature store |
| Ad | creative embedding, advertiser, historical action rates | Minutes to a day |
| Context | surface, position in the feed, time of day, device, connection | The request |
| Real-time counts | this person's ad engagement in the last minutes; the ad's recent action rate | Seconds, from streaming counters |

Every feature must be computed the same way in training and in serving. The cheapest way to make sure is to log the features actually served with each impression and train on that log, rather than recomputing them later from a different pipeline.

## 4. Calibration: where ranking breaks in ads

A content ranker only needs the right order. An ads ranker needs the right numbers, because value is bid times probability. If pCTR runs 20% high for one campaign, that campaign wins auctions it should lose and pays for clicks it does not get, which an advertiser notices as a higher cost per result.

- **Calibrate after the model.** Fit a mapping from predicted to observed rates, per surface and per advertiser objective, and apply it before the auction.
- **Watch predicted over observed**, per campaign per day, and alert when it drifts. It is the single most useful ranking metric in production.
- **Exploration skews it.** The reserve for new ads in retrieval wins some auctions on optimistic estimates. Keep those impressions marked, so their outcomes correct the estimates without biasing the rest.

## 5. Training data

- **Labels come from final verdicts.** An impression or click the [post filter](../../ad-event-filter/post-filter/) judged invalid is not a label. Training on bot clicks teaches the model to show ads to bots.
- **Conversions are late.** A purchase can follow a click by days. A model trained only on what has arrived so far learns that recent ads convert badly. Either wait for the attribution window before using a day's data, or train on fresh data with a correction for labels that have not arrived yet.
- **Position bias.** Ads higher in the feed get more clicks for being higher. Log the position and include it in training, then score at a fixed position when ranking.
- **Freshness.** Retrain or fine-tune often enough that new ads and shifting interests are learned within hours, not weeks.

## 6. Quality and the person

The auction value needs a term for the person, not only the advertiser, or the feed fills with ads people hate. Predicted negative feedback is subtracted from value, and ad load, how many ads a feed load carries, is decided against the cost to engagement. Those are product decisions, but ranking has to supply the predictions they need.

## Open questions

- What did advertisers optimise for: clicks, installs, purchases, or a mix?
- How fresh were the models: daily retraining, or continuous?

## What to do on Monday

Plot predicted over observed action rate for your top 100 campaigns by spend, for the last week. Any campaign far from 1 is being mispriced in every auction it enters.

## Sources

- Meta, Facebook ad auctions explained: https://www.facebook.com/business/ads/ad-auction
- Meta, How Meta's ads system matches your ad to the right person at the right time: https://business.meta.com/news/how-metas-ads-system-matches-your-ad-to-the-right-person/
