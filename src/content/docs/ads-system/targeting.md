---
title: "Targeting and retrieval: from millions of ads to a few thousand"
description: "How an ads system decides which of millions of live ads may reach a person, and finds a few thousand good candidates in about 10 milliseconds."
draft: true
sidebar:
  label: Targeting and retrieval
  order: 2
---

An advertiser says who an ad is for. Retrieval turns that around: given one person on one feed load, which of millions of live ads may they see, and which few thousand are worth ranking? It has about 10 ms, and it must never show an ad to someone the advertiser excluded or the policy forbids. The [overview](../overview/) shows where it sits in the request.

## Owner points

- ads targeting
- ads selection

## 1. What an advertiser can target

Proposal. The usual kinds, each becoming one or more attributes of the person or the request:

| Kind | Examples | Where the person's side comes from |
| --- | --- | --- |
| Demographic | age range, language | Profile |
| Location | country, region, radius around a point | Request IP and profile, coarsened |
| Device and context | OS, app version, connection type, surface | Request |
| Interests and behaviour | topics engaged with recently | User features, updated by streaming jobs |
| Custom audiences | the advertiser's own customer list, matched on hashed identifiers | A set of audience ids per user |
| Lookalikes | people similar to a custom audience | A set of audience ids per user, built offline |
| Exclusions | existing customers, people who already converted | The same sets, negated |
| Broad, model-chosen | "find the people likely to act" | Embedding retrieval, section 3 |

Every targeting spec becomes a boolean expression over those attributes: an AND of clauses, each an OR of values, some negated. "Country is US or CA, and age is 25 to 44, and not in audience 812" is three clauses.

## 2. The targeting index

Evaluating 10 million expressions per request is out of the question. The index turns the question around: for each attribute value, which ads have a clause that accepts it?

1. **Build** an inverted index from `(attribute, value)` to the ads whose expressions mention it, grouped by how many clauses each expression has.
2. **Look up** the person's attribute values, a few dozen, and walk their posting lists.
3. **Count** how many clauses of each ad were satisfied. An ad is a match when every clause is, and no negated clause fires.
4. **Ads with no targeting on an attribute** sit in a "matches anything" list for it, so they are not missed.

Where it breaks:

- **Huge posting lists.** "Country is US" may hold millions of ads. Walk the most selective attributes first and stop expanding an ad once it cannot match. Ads that target only broad attributes are better found by section 3.
- **Freshness.** A paused ad that keeps serving bills an advertiser who said stop. The index is rebuilt as immutable snapshots, with a stream of deltas from the campaign store applied in between, and a pause or a budget exhaustion goes out as a delta within seconds (target).
- **Size.** 10 million ads at about 1 KB of targeting each is about 10 GB. That fits in every ad server's memory, so I'd replicate the index rather than shard it. Sharding by ad id across retrieval servers means a fan-out per request, and fan-out is tail latency. Shard only when the index no longer fits, and then measure the tail.

## 3. Embedding retrieval

Rules find ads the person matches. They do not find the ads the person is likely to care about, and broad campaigns that let the platform choose the audience have almost no rules at all. So a second source runs beside the index:

- A two-tower model maps the person and every ad into the same vector space; close vectors mean likely engagement.
- Ad vectors sit in an approximate nearest neighbour index in memory. The person's vector is computed per request from their features.
- The nearest few thousand ads are taken, then checked against the targeting index, because an embedding match never overrides an exclusion.

The two sources are merged with a quota for each, so neither can crowd the other out, and a small share is reserved for new ads with little history, which neither source would otherwise surface. That reserve is how new ads earn the data the [ranking](../ranking/) models need.

## 4. Eligibility

Matching is not the same as allowed to show now. Before ranking, the ad server drops:

| Check | Data | Cost |
| --- | --- | --- |
| Invalid traffic: the request itself | The [pre-bid filter](../../ad-event-filter/online-filter/), in process | Microseconds, before retrieval even starts |
| Status and schedule: paused, ended, outside its hours | The ad index | In memory |
| Budget: campaign has nothing left today | Pacing state in memory ([budget pacing](../pacing/)) | In memory |
| Frequency caps: this person has seen the campaign enough | `checkCaps` to the counting service | One call for all candidates, 5 ms timeout, fails open |
| Policy and brand safety: restricted categories, advertiser blocklists | The ad index and the request | In memory |

Everything except the cap check is in memory, and the cap check is one call per request, not per ad.

## 5. Privacy

Targeting is where privacy rules bite first. A system like this needs minimum audience sizes, so an ad cannot be aimed at a handful of identifiable people; restricted categories, such as housing, employment and credit in some markets, with targeting options removed; and custom audiences matched only on hashed identifiers, with the raw lists never stored. These are policy decisions for the platform's lawyers, but the index must be able to enforce them per ad and per market.

## Open questions

- Which targeting kinds did the platform offer, and was broad, model-chosen targeting the default?
- How large was the live ad inventory, and did the index fit in memory?

## What to do on Monday

Measure, for one day, how many candidates retrieval returns per request and how many of them win anything. If almost none of the bottom half ever wins, retrieval is spending ranking's budget on ads that never had a chance.

## Sources

- Meta, How Meta's ads system matches your ad to the right person at the right time: https://business.meta.com/news/how-metas-ads-system-matches-your-ad-to-the-right-person/
