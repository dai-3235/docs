---
title: "Online filter: a status for every event, in the call"
description: "The real-time half of the ad event filter: lists and rules in memory, short-window counts and frequency caps in Redis, Finagle threading and no queue on the path."
draft: false
sidebar:
  label: Online filter
  order: 3
---

Two filters run before anything reaches the queue. The pre-bid filter runs inside the ad server, on the ad request, so an invalid request never becomes an event at all. The online event filter answers every event while the collector waits: valid, invalid with the rule that fired, or valid but over a frequency cap. Both have microseconds to milliseconds and one request or batch to look at, so they do only what can be done from memory. Everything slower belongs to the [post filter](../post-filter/). The [overview](../overview/) shows how the three fit.

## 1. What is on the path, and what is not

```mermaid
flowchart LR
  RQ["Ad request"] --> AS["Ad server<br/>pre-bid filter in process"]
  AS -- "checkCaps" --> C["Redis Cluster<br/>counting service"]
  AS -- "ad served" --> EC["Event collectors"]
  EC -- "filterEvents, batch" --> F["Online event filter<br/>Finatra ThriftMux"]
  F -- "increments and cap checks,<br/>one round trip per node" --> C
  F -- "statuses" --> EC
  EC -- "events with statuses" --> K["Kafka"]
  BG["Rules, lists, flags<br/>background subscription"] -.-> AS
  BG -.-> F
```

On the event filter's path: its memory and one pipelined round trip to Redis. Not on the path: Kafka, S3, the list sources, PostgreSQL. Rules, lists and flags arrive in the background, on a thread of their own, and are swapped into memory whole. If that background feed stops, the filter keeps answering from the last versions it has; it never waits for a new one.

The collector stores each event with its status after the call. The filter writes nothing anywhere, so there is no write that can slow the call and no event that can be lost between decision and storage.

## 2. The pre-bid filter, in the ad server

The pre-bid filter runs on the ad request, before an ad is chosen. A request it refuses gets no ad, so it creates no impression, no click and nothing for the queue or the post filter to remove later. It is the cheapest place to stop invalid traffic, and the only one that saves the ad slot.

**In the ad server's own process.** Its checks are the event filter's steps 1 and 2 below: reference lists and flags. Those are memory lookups that take microseconds, so the ad server holds the same versioned lists and flags itself, through a shared library and the same background subscription. A remote call to another service would add a network hop, a failure mode and a capacity tier to the serving path, all to answer a lookup that costs less than the call. The price is memory in every ad server pod, a few megabytes of lists plus the bounded flag set, and one library both sides must keep in step. Each status records the list version, so a mismatch shows.

**One remote call, for frequency caps.** Caps are state per user, so they live in [Redis](#5-frequency-caps-online), not in the ad server. The ad server runs `checkCaps`, a read-only script on the user's slot, with the user, or the device for logged-out traffic, and the candidate campaigns. It answers which candidates are at their cap, and the ad server leaves them out of the auction. It never puts one campaign in two slots of the same request.

**Only general, confirmed findings.** A pre-bid refusal is visible to the source: it asked for an ad and got none. The MRC rules warn that visible blocking teaches the source what was detected ([compliance](../compliance/)). So the pre-bid filter uses only general flags and lists: known data centre ranges, known bots, blocked sources, keys over a clear threshold. Sophisticated findings stay silent, applied by the event filters as "not billable".

**Fail open.** `checkCaps` is read-only, so the ad server hedges it: if the primary has not answered in 2 ms (target), the same read goes to the shard's replica, which may be a few milliseconds behind. That cuts the tail from a slow primary as well as from the network. If it still misses its deadline (5 ms, target), the ad server serves without it. The event filter and the post filter still keep over-cap impressions out of billing, so a timeout gives away an impression; it never overcharges an advertiser.

## 3. The event filter's checks, cheapest first

A batch of about 100 events (assumption) goes through the checks in this order. Each event stops at the first check that rejects it, so most invalid traffic never costs a count.

| Step | Check | Where the data comes from | Cost |
| --- | --- | --- | --- |
| 0 | Signed impression id: a forged or altered token, or a click with no valid impression | The HMAC key, held in memory ([late events and dedupe](../late-events/)) | One HMAC |
| 1 | Reference lists: data centre IP ranges, known spiders and bots, non-browser user agents, blocked sites and apps | The [list service](../feedback-and-lists/), held whole in memory | A binary search over sorted IP ranges and one pass of a compiled string matcher |
| 2 | Flags: users, IPs and devices the post filter caught | The [feedback loop](../feedback-and-lists/), held whole in memory | One hash lookup per dimension |
| 3 | Stateless rules: field checks, impossible combinations, invalid placements such as a 0x0 ad | The rule set, compiled | Microseconds |
| 4 | Short-window counts and frequency caps | Redis: one script call per key, pipelined per node | One network round trip per batch |
| 5 | Count rules: bursts per user, IP, device | The counts returned in step 4 | Microseconds |

Steps 1 to 3 are the general invalid traffic checks the MRC rules require before anything is billed ([compliance](../compliance/)). Running them before counting matters for frequency caps too: an impression from a data centre must not use up a real user's cap.

## 4. Short-window counts

Redis holds windows up to 10 minutes: for each user and IP, a small hash of 60 one-second and 10 one-minute buckets with a 10-minute expiry. Redis runs here with replicas and without persistence. Losing a primary loses at most the writes its replica had not received, and the post filter counts every stored event again anyway, so an fsync on the write path would buy nothing.

### Counting across all pods: route, don't sync

No count is ever synchronised between pods. Each key has exactly one owner, the Redis Cluster hash slot it maps to, so its count lives in one place.

Keys carry a hash tag, `{u:123}` or `{ip:203.0.113.7}`, so all of one user's windows and caps share a slot and one Lua script can read and change them atomically. The ingestion service uses a cluster-aware client (Lettuce) that caches the slot map, groups a batch's script calls by node and pipelines them: one round trip per Redis node the batch touches. During a reshard the client follows `MOVED` and `ASK` redirects, so adding shards needs no change in the filter.

What it is not: an `INCR` per event. That would be millions of remote writes a second. A script call carries one key's combined increments for the whole batch, and its cap checks, and returns the counts the rules need.

The alternative I'd keep for later is a purpose-built in-memory counting service: keys routed with Finagle's partition-aware client, one writer thread per shard, counts in primitive arrays. It needs about half the CPU, because there is no command parsing or Lua, and a prototype of it is on the [tuning page](../one-pod/). But it is a service to build, reshard and fail over yourself. Redis gives the same single-writer model for free, because each shard runs scripts one at a time. Take that step when Redis p99 nears the 5 ms timeout at planned load, or Redis becomes the largest line in the CPU bill.

### Keeping state thread-safe

The rule is one writer per piece of state. Readers on other threads go through safe publication, never a lock on the hot path.

- **Counts in Redis.** Each shard runs one script to completion before the next, so a check-and-increment is atomic with no locks in our code. The price: a slow script stalls every key on that shard. Each script touches one key's fixed-size buckets and at most N cap entries per campaign, never a scan.
- **Flag set and lists.** One writer, the background subscriber; many readers. Flags are a `ConcurrentHashMap` keyed by a 64-bit hash of `(dimension, key)`, so reads are lock-free. Lists and the rule set are immutable and sit behind one `volatile` reference each, swapped whole, so a batch reads one version of each and never a mix.
- **Metrics.** `LongAdder`, not `AtomicLong`. Dozens of threads incrementing one atomic counter bounce a single cache line between cores.

### Hot keys

A hot key lands on one Redis shard, and adding shards does nothing for it. The defences, cheapest first:

1. **Skip flagged keys.** A flagged key's events are judged by the flag and send no increments. The hottest keys are nearly always attackers, so this removes most hot-key load on its own.
2. **Combine before sending.** A call sends at most one increment per key per batch, however many events the key had.
3. **Spread the slots.** Redis Cluster has 16,384 hash slots. Spread them evenly, and move a slot that stays hot onto a shard of its own.
4. **Salt what is left.** When one key still dominates a shard, split it into salted sub-keys and sum them on read. The ad dimension is the usual case: a large campaign is legitimately hot.

A big botnet has the opposite shape: millions of lukewarm keys. It does not make a hot shard; it makes the flag set grow in every filter pod at once. Cap the flag set per pod, keep the highest-scoring keys when full, and alert well before the cap.

## 5. Frequency caps, online

A frequency cap says a user sees a campaign at most N times in a window of up to 24 hours. Online, the job is to stop the impression that goes over, fast. Exactness is the [post filter's](../post-filter/) job, so the online count may be a little wrong as long as it is never slow.

- **Same call, same slot.** Cap checks travel in the script call the filter already makes for the user. All of a user's campaigns sit in one slot, with the user's burst counts. A large campaign is never a hot key, because the campaign is not the key.
- **Remember the last N, not a bucket ring.** For each user and campaign, the user's cap hash keeps the times of the last N impressions, where N is the cap. Any window up to 24 hours is then answered by counting how many of those fall inside it. Most pairs see one or two impressions a day, so most entries are tiny.
- **Valid impressions only.** The cap is checked only for events that passed steps 1 to 3, so general invalid traffic never uses up a real user's cap, which the MRC rules require. When a count rule in step 5 then rejects an event whose cap slot was already taken, the filter puts a release in its next script call for that user.
- **Cap settings.** Each campaign's cap and window come from PostgreSQL, through its change stream, into the memory of the ad servers and ingestion pods. The caller passes them to the script as arguments, because a script in a cluster may only touch keys in one slot.
- **Logged-out traffic.** Never key a cap on an empty user id: every logged-out impression would land on one "unknown" user, one shard, and make it the hottest key in the system. Key logged-out traffic by device, and skip the cap when there is neither.
- **Read before serving, written on impressions.** The pre-bid filter reads cap state with `checkCaps` before an ad is chosen; the event filter writes it when the impression arrives. Impressions are counted, not serves, because a served ad may never render. An impression reaches the counter seconds after its serve, so a campaign can be served once more inside that gap; the event filter and the post filter keep it out of billing.

Memory, with assumed counts to replace by measurement:

| State | Active (assumption) | Bytes | Total |
| --- | --- | --- | --- |
| Short windows, user and IP | 20 million keys, 20% with a full bucket ring | about 1 KB per full key in a compact hash | about 6 GB |
| Frequency caps | 200 million users, 6 capped campaigns each | about 250 per user: the key's own overhead plus a compact hash of six campaign fields | about 50 GB |
| Total | | | about 56 GB of primaries, about 112 GB with one replica each |

On small keys, Redis's own per-key overhead outweighs the payload, so measure with `MEMORY USAGE` on real keys before sizing. Keep each hash under the compact-encoding thresholds (`hash-max-listpack-entries` and `hash-max-listpack-value`); a hash that crosses them becomes a full hash table, several times larger.

What the online cap gets wrong, and who fixes it:

| Case | Online effect | Fixed by |
| --- | --- | --- |
| A collector retries a batch | Mostly caught: each cap entry keeps a hash of its impression id, so the retried impression is skipped | The post filter, which counts distinct event ids |
| A Redis primary fails | Writes its replica had not received are lost; for the seconds the failover takes, calls to that shard fail open | Within a minute, capped pairs from Flink (step 5 in the [overview](../overview/)); for billing, the post filter |
| An impression arrives late, out of order | Counted at its serve time if still inside the cap window | The post filter, which judges it against the final status ([late events](../late-events/)) |

## 6. Threading: Finagle's I/O threads are not your threads

Finagle runs one fixed pool of Netty I/O threads shared by every client and server in the process, and by default it runs your code on them: `Service.apply` and every Future callback. A connection is pinned to one I/O thread for life. Finatra is built on Finagle, so the same holds for a Finatra controller.

Evaluating 100 events at an assumed 50 µs each is 5 ms of CPU. Done on an I/O thread, it stalls every other connection pinned to that thread for 5 ms. So, for an 8 vCPU filter pod:

| Work | Runs on | Threads |
| --- | --- | --- |
| Decode, encode, socket reads and writes | Finagle Netty workers, set with `com.twitter.finagle.netty4.numWorkers` | 2 |
| Rule evaluation | A fixed evaluation pool with a bounded queue | 6 |
| Rules, lists and flags subscription | One background thread | 1 |
| Timers | Finagle's timer | Shared; keep timer work tiny |

The trap is step 5 of the checks. The Redis response arrives on the Redis client's I/O thread, and a callback chained onto it runs there too. If the count rules run in that callback, evaluation has quietly moved back onto an I/O thread. Each stage must hop back to the evaluation pool explicitly, with `FuturePool` on the evaluation executor. The alternative is Finagle's experimental offload (`com.twitter.finagle.offload.numWorkers`), which runs application code and callbacks off the I/O threads for the whole process.

I'd use the explicit pool. It makes every hop visible in code review, and the bounded queue gives a clean overload signal: when it is full, the filter rejects at once instead of queueing past the caller's deadline.

In Redis, `checkCaps` is a read-only script on the user's slot, so it never races the increments. In the ad server, the pre-bid lookups run on the request thread with no hop at all.

Virtual threads don't change this picture. They make blocking code cheap to run concurrently. This service is asynchronous already, and its expensive part is CPU, which no kind of thread makes cheaper.

## 7. When a dependency is slow

| Problem | What you see | What the design does |
| --- | --- | --- |
| Slow Redis shard | Every batch touching its keys waits | A 5 ms timeout (target) on the Redis call, then statuses from steps 1 to 3 only, marked partial. Redis Cluster promotes a failed primary's replica |
| A shard loses both primary and replica | Bursts and caps for its keys reset | Accepted: short windows refill in 10 minutes, capped pairs come back from Flink, and the post filter catches the rest |
| Background feed stalls | Lists and flags stop updating | Keep answering from the last versions; alert on the age of each version, not on the feed's errors |
| Retry storms from collectors | A slow filter gets retried and gets slower | Finagle retry budgets on the collectors; a concurrency limit on the filter so overload is rejected at once with a nack |
| Logged-out traffic on caps | One Redis shard pegged by user "unknown" | Key by device when there is no user; skip caps when there is neither |
| A whole batch fails | A decode error or a rule that throws | Return "unchecked" for the affected events, never an error. The post filter judges them |
| A big key or a slow script | One Redis shard stalls, and every key on it waits | Fixed-size structures per key, scripts with bounded work, and alerts on Redis's slow log and latency monitor |

Finagle defaults that matter here, from its docs: a client's request timeout is unbounded by default; retries draw from a budget of about 20% of requests plus 10 a second; a server's concurrency limit is off by default. Set all three. On the Redis client, set a command timeout and never let it retry an increment.

## 8. The API

| Operation | Direction | Input | Result | Safe to repeat |
| --- | --- | --- | --- | --- |
| `filterEvents` (Thrift) | Collector to filter | batch of events | a status and reason per event, a partial flag, the rule and list versions | Yes; online counts may double, and the post filter counts distinct events |
| `checkCaps` (Redis script) | Ad server to Redis | user or device, candidate campaigns and their caps | the campaigns at their cap | Yes |
| `countAndCheck` (Redis script) | Filter to Redis, one call per key, pipelined per node | combined increments, cap checks and releases for one user or IP | short-window counts and over-cap answers | No; the filter does not retry it |

The full contracts, deadlines and the admin APIs are on the [API design](../api-design/) page.

## 9. Limits

- A burst on keys of a failing Redis shard passes for the seconds of the failover, or for up to 10 minutes if the replica is lost too. The post filter still removes it before billing.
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
- Redis, Cluster specification (hash slots, hash tags, redirects): https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/
- Redis, Scripting with Lua (atomic execution, keys in one slot): https://redis.io/docs/latest/develop/interact/programmability/eval-intro/
- Finatra user guide: https://twitter.github.io/finatra/user-guide/
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020), GIVT and frequency capping: https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
