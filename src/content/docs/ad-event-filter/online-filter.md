---
title: "Online filter: a verdict on every event, in the call"
description: "The real-time half of the ad event filter: lists, rules, short-window counts and frequency caps in memory, with Finagle threading and no queue on the path."
draft: true
sidebar:
  label: Online filter
  order: 2
---

The online filter answers every event while the collector waits: valid, invalid with the rule that fired, or valid but over a frequency cap. It has milliseconds and one batch to look at, so it does only what can be done from memory. Everything slower belongs to the [post filter](../post-filter/). The [overview](../overview/) shows how the two fit.

## Owner points

- Online filter basically focuses on the real-time events, nothing about Kafka or anything. So once we receive the events, we'll start filtering out the invalid traffic.
- for anything like frequency capping or similar, it has to go very quickly and filter it out if the traffic violates there.
- how to design for the java threading, concurency ...
- also with finagle, Finatra

## 1. What is on the path, and what is not

Proposal.

```mermaid
flowchart LR
  EC["Event collectors"] -- "filterEvents, batch" --> F["Online filter<br/>Finatra ThriftMux"]
  AS["Ad server"] -- "checkRequest" --> F
  F -- "increments and cap checks,<br/>one call per owner" --> C["Counting service<br/>Finatra ThriftMux, in memory"]
  F -- "verdicts" --> EC
  BG["Rules, lists, flags<br/>background subscription"] -.-> F
  BG -.-> C
```

On the path: the filter's memory and one routed call to the counting service. Not on the path: Kafka, the event store, the list sources, any database. Rules, lists and flags arrive in the background, on a thread of their own, and are swapped into memory whole. If that background feed stops, the filter keeps answering from the last versions it has; it never waits for a new one.

The collector stores each event with its verdict after the call. The filter writes nothing anywhere, so there is no write that can slow the call and no event that can be lost between verdict and storage.

## 2. The checks, cheapest first

Proposal. A batch of about 100 events (assumption) goes through the checks in this order. Each event stops at the first check that rejects it, so most invalid traffic never costs a count.

| Step | Check | Where the data comes from | Cost |
| --- | --- | --- | --- |
| 1 | Reference lists: data centre IP ranges, known spiders and bots, non-browser user agents, blocked sites and apps | The [list service](../feedback-and-lists/), held whole in memory | A binary search over sorted IP ranges and one pass of a compiled string matcher |
| 2 | Flags: users, IPs and devices the post filter caught | The [feedback loop](../feedback-and-lists/), held whole in memory | One hash lookup per dimension |
| 3 | Stateless rules: field checks, impossible combinations, invalid placements such as a 0x0 ad | The rule set, compiled | Microseconds |
| 4 | Short-window counts and frequency caps | One call to each counting instance that owns a key in the batch | One network round trip per batch |
| 5 | Count rules: bursts per user, IP, device | The counts returned in step 4 | Microseconds |

Steps 1 to 3 are the general invalid traffic checks the MRC rules require before anything is billed ([compliance](../compliance/)). Running them before counting matters for frequency caps too: an impression from a data centre must not use up a real user's cap.

## 3. Short-window counts

The counting service holds windows up to 10 minutes in memory: 60 one-second and 10 one-minute buckets per key. Losing an instance loses at most 10 minutes of counts for its keys, which is why it needs no storage, and the post filter counts every stored event again anyway.

### Counting across all pods: route, don't sync

No count is ever synchronised between pods. Each key has exactly one owner, so its count lives in one place.

The filter uses Finagle's partition-aware ThriftMux client with consistent hashing, so a key always goes to the same counting instance, and a batch becomes one call per instance it touches. The partitioning APIs are marked experimental in the Finagle docs, so pin the Finagle version and test resharding. Finagle's default balancer, power of two choices, is not key-aware and would scatter one key's counts across instances.

The alternative I'd pass on is a shared counter store with an `INCR` per event. That is millions of remote writes a second, and every hot key landing on one shard of the store: the same ownership problem, moved into a system you can't tune.

### Keeping counts thread-safe

The rule is one writer per piece of state. Readers on other threads go through safe publication, never a lock on the hot path.

- **Counts in the counting service.** Calls arrive on several Netty threads at once, so each instance splits its keys into shards, one per core, each with one thread and a queue. A Netty thread puts the increments on the owning shard's queue and returns a Future; the shard thread applies them to plain `int` arrays and completes the Future. No locks, no atomics, and a hot key only ever touches one thread.
- **Flag set and lists.** One writer, the background subscriber; many readers. Flags are a `ConcurrentHashMap` keyed by a 64-bit hash of `(dimension, key)`, so reads are lock-free. Lists and the rule set are immutable and sit behind one `volatile` reference each, swapped whole, so a batch reads one version of each and never a mix.
- **Metrics.** `LongAdder`, not `AtomicLong`. Dozens of threads incrementing one atomic counter bounce a single cache line between cores.

The alternative, a shared `ConcurrentHashMap` with `compute` per key written by any Netty thread, works until an attack, and then every request for the hot key contends on one map bin. Sharding by thread removes the contention instead of tuning it.

### Hot keys

A hot key lands on one counting shard, and adding pods does nothing for it. The defences, cheapest first:

1. **Skip flagged keys.** A flagged key's events are judged by the flag and send no increments. The hottest keys are nearly always attackers, so this removes most hot-key load on its own.
2. **Combine before sending.** A call sends at most one increment per key per batch, however many events the key had.
3. **Spread the hash ring.** Many virtual nodes per instance (Finagle's default is 160) keep a few hot keys from landing on one pod.
4. **Salt what is left.** When one key still dominates a shard, split it into salted sub-keys and sum them on read. The ad dimension is the usual case: a large campaign is legitimately hot.

A big botnet has the opposite shape: millions of lukewarm keys. It does not make a hot shard; it makes the flag set grow in every filter pod at once. Cap the flag set per pod, keep the highest-scoring keys when full, and alert well before the cap.

## 4. Frequency caps, online

Proposal. A frequency cap says a user sees a campaign at most N times in a window of up to 24 hours. Online, the job is to stop the impression that goes over, fast. Exactness is the [post filter's](../post-filter/) job, so the online count may be a little wrong as long as it is never slow.

- **Same call, same owner.** Cap checks travel in the counting call the filter already makes. They are routed by user, so all of a user's campaigns sit with one owner, the same instance that holds the user's burst counts. A large campaign is never a hot key, because the campaign is not the key.
- **Remember the last N, not a bucket ring.** For each user and campaign, the shard keeps the times of the last N impressions, where N is the cap. Any window up to 24 hours is then answered by counting how many of those fall inside it. Most pairs see one or two impressions a day, so most entries are tiny.
- **Valid impressions only.** The cap is checked only for events that passed steps 1 to 3, so general invalid traffic never uses up a real user's cap, which the MRC rules require. When a count rule in step 5 then rejects an event whose cap slot was already taken, the filter puts a release in its next call to that owner.
- **Cap settings.** Each campaign's cap and window arrive on the background subscription, like rules.
- **Logged-out traffic.** Never key a cap on an empty user id: every logged-out impression would land on one "unknown" user, one shard, and make it the hottest key in the system. Key logged-out traffic by device, and skip the cap when there is neither.
- **Before serving, too.** The ad server's `checkRequest` carries the candidate campaigns. The filter routes them to the user's counting owner, which answers which are at their cap from the same state, read-only. The ad server never puts one campaign in two slots of the same request. An impression still reaches the counter seconds after its serve, so a campaign can be served once more inside that gap; the impression check and the post filter keep it out of billing.

Memory, with assumed counts to replace by measurement:

| State | Active (assumption) | Bytes | Total |
| --- | --- | --- | --- |
| Short windows, user and IP | 20 million keys, 20% with a full bucket ring | about 624 per full key, measured in the prototype | about 4 GB |
| Frequency caps | 200 million users, 6 capped campaigns each | about 16 per pair (campaign id, two 4-byte times), 48 per user | about 29 GB, budget 60 GB |

The budget is twice the estimate because the prototype's full keys came out at twice the estimate too. Both kinds of state live in primitive arrays per shard, never in a map of boxed objects, which would be several times larger and give the collector millions of objects to trace.

What the online cap gets wrong, and who fixes it:

| Case | Online effect | Fixed by |
| --- | --- | --- |
| A collector retries a batch | The impressions count twice; a valid one may be marked over the cap | The post filter, which counts distinct event ids |
| A counting instance restarts | Its users' cap state is gone; over-cap impressions pass | Within a minute, the feedback loop's capped pairs for those users; for billing, the post filter |
| An impression arrives late, out of order | Counted at arrival | The post filter, which orders by server time and event id |

## 5. Threading: Finagle's I/O threads are not your threads

Finagle runs one fixed pool of Netty I/O threads shared by every client and server in the process, and by default it runs your code on them: `Service.apply` and every Future callback. A connection is pinned to one I/O thread for life. Finatra is built on Finagle, so the same holds for a Finatra controller.

Evaluating 100 events at an assumed 50 µs each is 5 ms of CPU. Done on an I/O thread, it stalls every other connection pinned to that thread for 5 ms. So, for an 8 vCPU filter pod:

| Work | Runs on | Threads |
| --- | --- | --- |
| Decode, encode, socket reads and writes | Finagle Netty workers, set with `com.twitter.finagle.netty4.numWorkers` | 2 |
| Rule evaluation | A fixed evaluation pool with a bounded queue | 6 |
| Rules, lists and flags subscription | One background thread | 1 |
| Timers | Finagle's timer | Shared; keep timer work tiny |

The trap is step 5 of the checks. The counting call's response arrives on a Finagle client I/O thread, and a callback chained onto it runs there too. If the count rules run in that callback, evaluation has quietly moved back onto an I/O thread. Each stage must hop back to the evaluation pool explicitly, with `FuturePool` on the evaluation executor. The alternative is Finagle's experimental offload (`com.twitter.finagle.offload.numWorkers`), which runs application code and callbacks off the I/O threads for the whole process.

I'd use the explicit pool. It makes every hop visible in code review, and the bounded queue gives a clean overload signal: when it is full, the filter rejects at once instead of queueing past the caller's deadline.

The pre-bid check is the exception. Its work is a few hash lookups, microseconds, so it runs on the Netty thread with no hop at all.

Virtual threads don't change this picture. They make blocking code cheap to run concurrently. This service is asynchronous already, and its expensive part is CPU, which no kind of thread makes cheaper.

## 6. When a dependency is slow

| Problem | What you see | What the design does |
| --- | --- | --- |
| Slow counting instance | Every call touching its keys waits | A 5 ms timeout (target) on the counting call, then verdicts from steps 1 to 3 only, marked partial. Ejection of a failing instance from the hash ring |
| Counting instance restarts | Bursts and caps for its keys reset | Accepted: short windows refill in 10 minutes, capped pairs come back from the feedback loop, and the post filter catches the rest |
| Background feed stalls | Lists and flags stop updating | Keep answering from the last versions; alert on the age of each version, not on the feed's errors |
| Retry storms from collectors | A slow filter gets retried and gets slower | Finagle retry budgets on the collectors; a concurrency limit on the filter so overload is rejected at once with a nack |
| Logged-out traffic on caps | One counting shard pegged by user "unknown" | Key by device when there is no user; skip caps when there is neither |
| A whole batch fails | A decode error or a rule that throws | Return "unevaluated" for the affected events, never an error. The post filter judges them |
| A table grows under load | Calls to one counting shard stall for tens of milliseconds | Pre-size each shard for its active keys and evict by generation: two tables, the older dropped every 10 minutes. The prototype's p99 spikes all came from a resize |

Finagle defaults that matter here, from its docs: a client's request timeout is unbounded by default; retries draw from a budget of about 20% of requests plus 10 a second; a server's concurrency limit is off by default; the partition-aware client does not eject a failing instance by default. Set all four.

## 7. The API

| Operation | Direction | Input | Result | Safe to repeat |
| --- | --- | --- | --- | --- |
| `filterEvents` (Thrift) | Collector to filter | batch of events | verdict per event, partial flag, rule and list versions | Yes; online counts may double, and the post filter counts distinct events |
| `checkRequest` (Thrift) | Ad server to filter | user, IP, device, candidate campaigns | verdict and reason, and the campaigns at their cap | Yes |
| `countAndCheck` (Thrift) | Filter to counting service | increments, cap checks and releases for one owner | short-window counts and over-cap answers | No; the filter does not retry it |

## 8. Limits

- A burst on keys owned by a restarting counting instance passes for up to 10 minutes. The post filter still removes it before billing.
- Online cap answers can be wrong in both directions after retries and restarts. Billing never relies on them.
- Lists and flags are at most a minute old. Anything newer is the post filter's to catch.
- A capped campaign can be served once more in the seconds between a serve and its impression, and when a cap check fails open. Billing is unaffected.

## Open questions

- Which dimensions need short-window counts inside the call? The draft assumes user and IP.
- Is 10 minutes the right boundary between online short windows and the post filter's long ones?
- When the cap check misses its deadline, the ad server serves anyway, as drafted. Must some campaigns fail closed instead?

## What to do on Monday

Find every place your Finagle service does real work in a Future callback or `Service.apply`, and move it to an explicit pool. Then put a timeout on every client that has none.

## Sources

- Finagle, Threading Model: https://twitter.github.io/finagle/guide/ThreadingModel.html
- Finagle, Flags (`netty4.numWorkers`, offload): https://twitter.github.io/finagle/guide/Flags.html
- Finagle, Clients (timeouts, retry budgets, load balancers): https://twitter.github.io/finagle/guide/Clients.html
- Finagle, Servers (concurrency limit, rejection): https://twitter.github.io/finagle/guide/Servers.html
- Finagle, ThriftMux Partition Aware Client: https://twitter.github.io/finagle/guide/PartitionAwareClient.html
- Finatra user guide: https://twitter.github.io/finatra/user-guide/
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020), GIVT and frequency capping: https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
