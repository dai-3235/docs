---
title: "API design"
description: "Every API of the ad event filter in one place: the Thrift call and Redis scripts on the hot path, the topic contracts, the admin APIs and the reporting APIs, with deadlines and retry rules."
draft: false
sidebar:
  label: API design
  order: 2
---

This page collects every interface of the ad event filter: the calls on the serving path, the data contracts on the topics, the admin APIs analysts use, and the reporting APIs for billing and advertisers. The [overview](../overview/) shows where each part sits; the pages linked below explain the behaviour behind each call.

## 1. Rules every API follows

- **Three protocols, by audience.** `filterEvents` uses Thrift over ThriftMux: compact, multiplexed, and with Finagle's timeouts, nacks and retry budgets built in. The counting calls are Redis Lua scripts, called by name with `EVALSHA`. Admin and reporting APIs use HTTP with JSON, because people and dashboards call them.
- **Every call has a deadline.** The caller sets it and the callee stops working when it has passed. No call on the serving path has an unbounded timeout, which is Finagle's default.
- **Repeat safety is stated per call.** Each operation below says whether a retry is safe, and what a retry can cost.
- **Overload is a nack, not a slow answer.** A full evaluation queue rejects at once with a retryable nack, so the caller can go elsewhere while it still has time.
- **Compatible changes only.** Thrift fields are optional, numbered and never reused; HTTP APIs add fields and never change one's meaning. Breaking changes get a new method or a new path.
- **Every decision names its versions.** Every result carries the rule set version and list versions it used, so it can be explained and audited later.

## 2. Hot-path calls

| Operation | Caller to callee | Deadline (target) | Safe to repeat | On failure |
| --- | --- | --- | --- | --- |
| `filterEvents` | Collector to online filter | 40 ms p99, collector timeout 50 ms | Yes. Online counts may double; the post filter counts distinct events | The collector stores the events as unchecked; the post filter judges them |
| `checkCaps` | Ad server to Redis, one script call on the user's slot | 5 ms | Yes; read-only, so it may be hedged to the replica | The ad server serves without it (fails open) |
| `countAndCheck` | Ingestion service to Redis, one script call per user or IP, pipelined per node | 5 ms | No; increments are not idempotent, so it is never retried or hedged | Results from lists, flags and rules only, marked partial |

The pre-bid filter's list and flag checks have no RPC at all. They are a library call inside the ad server, `PrebidFilter.check(request)`, reading the same versioned data the online filter holds ([online filter](../online-filter/)).

A sketch of the main contract:

```txt title="event_filter.thrift"
enum Status {
  VALID = 1,
  INVALID = 2,
  OVER_CAP = 3,
  UNCHECKED = 4
}

struct Event {
  1: optional string impressionToken
  2: optional i32 eventType
  3: optional i64 receiveTimeMs
  4: optional i64 userId
  5: optional string deviceId
  6: optional binary ip
  7: optional string userAgent
}

struct Result {
  1: optional Status status
  2: optional string reason
}

struct FilterRequest {
  1: optional list<Event> events
}

struct FilterResponse {
  1: optional list<Result> results
  2: optional bool partial
  3: optional string versions
}

service EventFilter {
  FilterResponse filterEvents(1: FilterRequest request)
}
```

The two counting calls are scripts loaded into every Redis primary and replica:

| Script | Keys | Arguments | Returns |
| --- | --- | --- | --- |
| `checkCaps` | `{u:<user or device>}:cap` | now, then each candidate campaign with its cap N and window | the campaigns at their cap |
| `countAndCheck` | `{u:<user>}:win` and `{u:<user>}:cap`, or `{ip:<ip>}:win` | now, the batch's combined increments for this key, then each impression's campaign, cap, window and id hash, and any releases | the window counts and, per impression, over cap or not |

Both keys of a call share a hash tag, so they sit in one slot, which a script in Redis Cluster requires. Cap settings travel as arguments, because the campaign's own settings live under other keys in other slots.

Notes on the shapes:

- **The event id is the signed impression token**, not a field the client chooses ([late events and dedupe](../late-events/)). Serve time is read from the token; receive time is set by the collector.
- **The cap key is the user id, or the device id for logged-out traffic.** A request with neither skips caps.
- **Candidate lists are bounded**, 500 campaigns per `checkCaps` (assumption), because a long script stalls every other key on its Redis shard.
- **One result per event, in request order**, so a collector matches them by position and needs no event id in the reply.
- **Four statuses, each with a different consequence.** `INVALID` is never billed and is reported as invalid traffic. `OVER_CAP` is real traffic that is not billed, and is not invalid traffic. `UNCHECKED` means the filter could not decide, so the post filter will. `reason` is the rule that fired, empty when the event is valid. The other pages call this status the event's verdict.
- **Campaign and ad are not in the request.** They are inside the signed impression token, so a client cannot change who pays. The site or app comes from the token too.
- **`versions` is one string**, such as `rules=812;lists=4411`, stored with every event, so any result can be traced to the exact rules and lists behind it.

## 3. Data contracts on the topics

Topics are APIs too: their records are read by other teams and kept for audits. Each has a versioned schema, and fields are only ever added. Capped pairs are not a topic: Flink writes them straight into Redis.

| Topic | Key | Record | Producer | Consumers |
| --- | --- | --- | --- | --- |
| Labelled events | user | event fields, serve time, receive time, verdict, rule id, rule and list versions | Ingestion service | Flink, the S3 sink |
| Auction log | impression id | campaign, price, auction value, runner-up, serve time | Ad servers | Flink (spend), the S3 sink (billing, disputes) |
| Flags | dimension and key hash | class (general or sophisticated), rule id, score, expires at | Flink and Spark | Ad servers (general only), ingestion service |
| Lists | kind | version manifest and chunks, approver, reason | List service | Ad servers, online filter |
| Rule sets | rule set id | version, rule text, compiled form, approver | Rules API | Ad servers, online filter |

## 4. Admin APIs

For integrity analysts. Every write is authenticated, audited and versioned, which the MRC rules ask for as change and access control ([compliance](../compliance/)).

| Operation | What it does | Safe to repeat |
| --- | --- | --- |
| `PUT /rules/{version}` | Submit a rule set; returns compile errors or the accepted version | Yes, by version |
| `POST /rules/{version}/shadow` | Run the version on a copy of live traffic; returns the diff against the live version | Yes |
| `POST /rules/{version}/activate` | Make the version live everywhere | Yes |
| `POST /rules/rollback` | Return to a named earlier version | Yes |
| `POST /lists/{kind}/entries` | Add entries with a reason and an expiry; creates a pending version | Yes, with a client request id |
| `GET /lists/{kind}/versions/{v}/diff` | Changed entries and shadow results | Yes |
| `POST /lists/{kind}/versions/{v}/approve` | Publish a pending version | Yes |
| `POST /lists/{kind}/rollback` | Return to a named earlier version | Yes |
| `GET /flags/{dimension}/{key}` | The flag on a key, with its rule and history | Yes |
| `DELETE /flags/{dimension}/{key}` | Lift a flag early, with a reason | Yes |
| `GET /counts/{dimension}/{key}` | Current short-window counts from Redis, for debugging a decision | Yes |

Rule thresholds and list contents are never exposed outside these APIs. An attacker who can read the thresholds can stay under them.

## 5. Reporting and billing APIs

Billing reads the PostgreSQL ledger that Spark writes, not an API. Advertisers and support use these, through the gateway and the query service (steps 13 to 16 of the [high level design](../overview/#3-high-level-design)):

| Operation | Caller | Returns |
| --- | --- | --- |
| `GET /reports/ivt?campaign={id}&date={d}` | Advertisers, read from OLAP | Invalid traffic removed for the campaign: general invalid traffic by category, sophisticated invalid traffic as a campaign total, and later credits against the date |
| `GET /verdicts/{eventId}` | Support, for disputes, read from S3 | The final verdict for one event, its reason, and the rule and list versions behind it |
| `GET /adjustments?account={id}&month={m}` | Advertisers and support, read from PostgreSQL | Credits for invalid traffic found after the month's invoice, against the original month |

The disclosure levels follow the MRC addendum: general invalid traffic in detail, sophisticated invalid traffic only as a campaign total, so the report does not teach an attacker which signal caught them.

## What to do on Monday

For each call your filter exposes, write down its deadline, whether a retry is safe, and what the caller does on failure. Any call with a blank in one of those three columns is the one that will surprise you in an incident.

## Sources

- Finagle, Clients (timeouts, retry budgets): https://twitter.github.io/finagle/guide/Clients.html
- Finagle, Servers (nacks and rejection): https://twitter.github.io/finagle/guide/Servers.html
- Apache Thrift, Interface Description Language: https://thrift.apache.org/docs/idl
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020): https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
