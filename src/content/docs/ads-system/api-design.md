---
title: "Ads system API design"
description: "Every interface of the ads system: the ad request, the calls the ad server makes, the auction log, campaign management, reporting and pacing, with deadlines and retry rules."
draft: false
sidebar:
  label: API design
  order: 2
---

This page collects the interfaces of the ads system, grouped by who calls them. The letters and numbers are the steps of the [high level design](../overview/#1-high-level-design). The event filter's own calls, `filterEvents` and the Redis counting scripts, are on the [event filter's API page](../../ad-event-filter/api-design/).

## 1. Rules every API follows

- **The serving path has a deadline, and every call on it spends from it.** The ad request has 100 ms (target). The ad server passes the time left to each call it makes, and every call has a fallback for when it misses.
- **Money is never taken from the client.** Prices, campaign ids and serve times travel inside the signed impression id or stay in the auction log. The client only echoes the token back.
- **Writes that change money are idempotent.** Campaign and budget changes take a client request id and a version, so a retried call cannot apply twice and a stale edit cannot overwrite a newer one.
- **Advertiser APIs never touch the serving path.** They write PostgreSQL and read OLAP through the query service; the ad server learns of changes from PostgreSQL's change stream.
- **Compatible changes only.** Fields are added, never reused or redefined. Breaking changes get a new version in the path.

## 2. The ad request (steps 1 and A)

`POST /v1/ads`, from the client through the gateway to the ad server.

| Field | Request | Response |
| --- | --- | --- |
| Who | user id or a device id for logged-out traffic, from the session, never from the body | |
| Where | surface, feed position of each open slot, app version, locale | |
| Context | connection type, coarse location from the gateway | |
| Ads | | per slot: creative, tracking URLs, a signed impression token |
| Timing | | a time to live; an ad shown after it expires is not billed |

```json title="POST /v1/ads response"
{
  "requestId": "r-7f3a",
  "ads": [
    {
      "slot": 2,
      "creative": { "type": "image", "url": "https://cdn.example/c/9912.jpg", "headline": "..." },
      "impressionToken": "v1.eyJpbXAiOiI4YzE...sig",
      "trackingUrls": { "impression": "/v1/events/impression", "click": "/v1/events/click" },
      "expiresAt": "2026-12-13T15:04:25Z"
    }
  ]
}
```

- **Deadline.** 100 ms p99 at the ad server (target). The feed renders without ads if it is late, so a slow answer is lost revenue, not an error.
- **Retries.** Safe, because nothing is charged at serve time. A retried request runs a new auction and gets new tokens; the tokens of the first answer simply never produce events. Committed spend from the first answer expires ([budget pacing](../pacing/)).
- **Empty is a valid answer.** No eligible ad, a refused request from the pre-bid filter, and a timeout all return an empty list with 200. A blocked source learns nothing from the status code.

The events that follow go to the ingestion service (step 2) and carry only the impression token and what the client saw: `POST /v1/events/impression` and `POST /v1/events/click`. Deciding whether they count is the event filter's job.

## 3. Calls the ad server makes

| Call | Callee | Deadline (target) | Safe to repeat | On failure |
| --- | --- | --- | --- | --- |
| `checkCaps` (step B) | Redis, one read-only script on the user's slot | 5 ms, hedged to the replica after 2 ms | Yes | Serve without caps (fail open) |
| Read committed spend and multipliers (step B) | Redis, reloaded every few seconds into memory, not per request | Off the request path | Yes | Keep the last values; pacing is stale, not down |
| Add committed spend (step B) | Redis, one script per campaign, batched every second | Off the request path | Yes; the script records each batch id and applies it once | Retry with the same batch id; if it still fails, drop it, and the campaign undercounts until Flink's confirmed spend catches up |
| `getFeatures` | ML Service | 5 ms | Yes | Rank without user features |
| `score` (step C) | ML Service, one batched call with about 200 candidates | 30 ms | Yes, so it may be hedged | Use the light ranker's order |

A sketch of the scoring contract, the one large call on the path:

```txt title="ranking.thrift"
struct Candidate {
  1: optional i64 adId
  2: optional i64 campaignId
  3: optional i32 objective
}

struct ScoreRequest {
  1: optional i64 userKey
  2: optional binary context
  3: optional list<Candidate> candidates
  4: optional i32 deadlineMs
}

struct Score {
  1: optional i64 adId
  2: optional double pClick
  3: optional double pConversion
  4: optional double pNegative
}

struct ScoreResponse {
  1: optional list<Score> scores
  2: optional string modelVersion
}

service Ranking {
  ScoreResponse score(1: ScoreRequest request)
}
```

Scores are calibrated probabilities, not ranks, because the auction multiplies them by bids ([ranking](../ranking/)). The model version is logged with every auction, so a price can be traced to the model that set it.

## 4. The auction log

The ad server writes one record per winner to Kafka, keyed by impression id. It is not drawn in the high level design, but billing depends on it.

| Field | Why |
| --- | --- |
| impression id, serve time | The join key with events, and the time that places spend in its day |
| campaign, ad, advertiser | Who pays |
| price and billing event (impression or click) | What they pay, and when |
| auction value, runner-up value, reserve | Why they won at that price, for disputes |
| model version, pacing multiplier, rule and list versions | Reproducing the decision |

Losing candidates are sampled, not logged in full. Flink joins the log to valid events for confirmed spend (step 5); the S3 copy (step 8) is what Spark bills from and what support reads for a dispute.

## 5. Campaign management (steps 13, 14, 15)

HTTP with JSON, through the gateway to the query service, which writes PostgreSQL.

| Operation | What it does | Safe to repeat |
| --- | --- | --- |
| `POST /v1/campaigns` | Create a campaign: objective, budget, schedule, bid strategy, targeting, frequency cap | Yes, with a client request id |
| `PATCH /v1/campaigns/{id}` | Change any of those; requires the version last read | Yes, by version; a stale version gets 409 |
| `POST /v1/campaigns/{id}/pause`, `/resume` | Stop or start delivery | Yes |
| `POST /v1/campaigns/{id}/creatives` | Add a creative; it serves only after policy review | Yes, with a client request id |
| `GET /v1/campaigns/{id}` | Current settings and review status | Yes |
| `POST /v1/audiences` | Upload a custom audience as hashed identifiers; the raw list is never stored | Yes, with a client request id |

Changes reach the ad servers through PostgreSQL's change stream within seconds (target), and caps, budgets and status reach Redis the same way (step 12). A pause is the change that must be fastest, because every impression after it is one the advertiser asked not to pay for. Measure the time from the 200 to the last serve.

Budgets are validated where they are written: a lower daily budget below today's spend so far stops delivery for the day instead of failing the call.

## 6. Reporting and billing (step 16, and the ledger)

| Operation | Reads | Returns |
| --- | --- | --- |
| `GET /v1/reports/delivery?campaign={id}&from=&to=&by=hour` | OLAP | Impressions, clicks, conversions and spend by hour, each row marked provisional or final |
| `GET /v1/reports/ivt?campaign={id}&date={d}` | OLAP | Invalid traffic removed, as on the [event filter's API page](../../ad-event-filter/api-design/) |
| `GET /v1/billing/invoices?account={id}` | PostgreSQL | Monthly invoices, with each day's final spend |
| `GET /v1/billing/adjustments?account={id}&month={m}` | PostgreSQL | Credits for invalid traffic found after an invoice, against the original month |

The provisional flag is part of the contract, not a footnote. Flink's rows (step 7) can change until Spark replaces them (step 10), and an advertiser who sees a number move should be able to tell why.

## 7. Pacing contracts

Pacing has no request API; its interfaces are keys in Redis, one set per data centre.

| Key | Written by | Read by | Contents |
| --- | --- | --- | --- |
| `{c:<campaign>}:committed` | Ad servers (B), every second | Pacing controller | Spend at serve time, by minute, expiring after a few minutes |
| `{c:<campaign>}:confirmed` | Flink (5) | Pacing controller | Spend from valid events, by minute |
| `{c:<campaign>}:lease` | Global budget coordinator | Pacing controller | This data centre's share of today's budget |
| `pacing:multipliers` | Pacing controller, every 10 s | Ad servers, reloaded every few seconds | One multiplier per active campaign, with a version |

The controller writes all multipliers as one versioned hash, so an ad server never mixes two rounds of decisions.

## What to do on Monday

Pause a test campaign and measure the time until the last ad server stops serving it. That number is how long an advertiser pays after saying stop, and no API document will tell you what it is.

## Sources

- Apache Thrift, Interface Description Language: https://thrift.apache.org/docs/idl
- Redis, Scripting with Lua: https://redis.io/docs/latest/develop/interact/programmability/eval-intro/
