---
title: "Design a real-time event filter at 600K events per second"
description: "A system design of a real-time ad event filter at 600K events per second: one pod first, JVM and Finagle threading, then measured steps out."
pubDate: 2026-12-13
kind: technical
tags: [system-design, concurrency, jvm]
draft: true
protected: false
---

An advertiser pays for every impression and click, and some of those come from bots, click farms and scripted accounts. If the bad events reach billing, the advertiser pays for nothing and stops trusting the numbers. The filter has to decide on every ad event as it happens, valid or invalid, while the stream peaks at 600,000 events per second.

This post designs that filter on the JVM with Finagle and Finatra. It starts with a single pod: what Kubernetes, the Linux box, the JVM and Finagle's threads have to agree on before one instance runs well. Then it scales out only as far as measurements demand. It is a design with labelled targets and assumptions, not a report on a running system.

## 1. Purpose and users

**Owner points**

- TODO: What the system is for, who uses it, and which user comes first.

**Draft**

Proposal. The filter exists so that billing and reporting only count events a person plausibly caused, and so the ad server stops spending on bots.

| User | What they need | When |
| --- | --- | --- |
| Event collectors | A verdict on each event in the batch they send | Milliseconds, in the call |
| Ad server | A yes or no on "is this request likely a bot?" before it picks an ad | Milliseconds, in the call |
| Billing and reporting | Every event stored with its verdict, plus corrections from long-window rules | Before billing closes |
| Integrity analysts | Rule changes that go live without a deploy, and the counts behind a decision | Minutes |

## 2. Requirements

**Owner points**

- design large scale in social media with 600K qps
- TODO: The few things it must do, and what it must never get wrong.

Proposal. The 600K figure is events per second into the filter. Every other target below is a placeholder for the owner to confirm or replace.

### Functional requirements

1. Take batches of ad events over a synchronous Finatra endpoint and return a verdict per event: valid, or invalid with the rule that fired.
2. Count events per key on several dimensions (user, IP, device, ad) over windows from one second to 24 hours.
3. Use short-window counts inside the call, so a burst is caught as it happens.
4. Use long-window counts, up to 24 hours, to flag keys for later calls and to correct earlier verdicts before billing.
5. Evaluate rules written in a small expression language, and load a new rule set without a restart.
6. Answer a pre-bid check: is this user, IP or device currently flagged?

### Non-functional requirements

| Quality | Target | Why it matters |
| --- | --- | --- |
| Throughput | 600K events per second at peak, run at no more than 50% CPU | The other half is for attack surges |
| Filter call latency | p99 under 20 ms for a batch (target) | The caller is holding events or an ad request |
| Pre-bid check | p99 under 10 ms (target) | It spends from the ad server's own deadline |
| Availability | The filter never blocks the caller; when a dependency is slow it answers with what it has | Ads and logging must keep flowing |
| Rule changes | Live in under a minute, atomically | Attacks change faster than deploys |

### Out of scope

Machine-learned fraud models, account-level spam enforcement, refunds to advertisers, and the dashboards analysts use to write rules.

## 3. The system in one picture

**Owner points**

- TODO: The parts you already have in mind.

```mermaid
flowchart LR
  EC["Event collectors"] -- "filterEvents, batch" --> F["Filter service<br/>Finatra ThriftMux"]
  AS["Ad server"] -- "checkRequest" --> F
  F -- "short-window counts<br/>sync, by key" --> C["Counting service<br/>Finatra ThriftMux, in memory"]
  F -- "verdicts" --> EC
  EC --> L["Labelled events<br/>Kafka"]
  F -- "long-window increments<br/>async" --> I["Increments<br/>Kafka"]
  I --> LW["Long-window counter<br/>Kafka Streams, 24 h"]
  LW --> G["Flags<br/>compacted Kafka topic"]
  LW --> X["Corrections<br/>Kafka"]
  G --> F
  R["Rules API<br/>Finatra HTTP"] --> F
```

**Draft**

Proposal. Two ideas to say out loud:

1. **The decision never waits on Kafka.** Everything the verdict needs is in the filter's memory or one synchronous call away. Kafka carries only work that tolerates seconds of lag.
2. **Every piece of mutable state has exactly one thread that writes it.** That is what lets this run at 600K events per second without locks, and without pods agreeing with each other about a count.

The parts:

- **Filter service.** A Finatra ThriftMux service. It evaluates stateless rules and flag lookups in memory, asks the counting service for short-window counts, and returns verdicts. It also answers the pre-bid check, which is the same flag lookup without the counting.
- **Counting service.** A Finatra ThriftMux service holding short-window counts (up to 10 minutes) in memory. The filter routes each key to the one instance that owns it. Losing an instance loses at most 10 minutes of counts for its keys, which is why it needs no storage.
- **Long-window counter.** A Kafka Streams application holding windows from 10 minutes to 24 hours in durable state. It flags keys for future calls and emits corrections for events already passed.
- **Flags.** A compacted Kafka topic that every filter pod holds in memory.
- **Rules API.** A Finatra HTTP service that validates, versions and publishes rule sets.

The collectors already store every event in Kafka. They store it with its verdict, so the filter adds no write to the call path and no event can be lost between verdict and storage.

### Where Kafka lag can hurt, and where it cannot

| Rule window | Where it is counted | What Kafka lag does |
| --- | --- | --- |
| Seconds to 10 minutes | Counting service, inside the call | Nothing. Kafka is not involved |
| 10 minutes to 24 hours | Long-window counter, from Kafka | Delays a flag by the lag. A few seconds against a one-hour or 24-hour threshold changes almost nothing |
| Any, after the fact | Corrections to billing | Must land before billing closes. Lag is measured against that deadline, not against the call |

A burst, the thing that needs a real-time answer, is always a short window. A 24-hour threshold is a slow-moving pattern by definition, so it can ride the queue.

## 4. Data model and stores

**Owner points**

- TODO: The main things to remember and how long to keep them.

**Draft**

Proposal.

| Record | Key fields | Where it lives | Why |
| --- | --- | --- | --- |
| Labelled event | event id, server time, user, IP, device, ad, verdict, rule id, rule set version | Kafka, written by the collector | Billing reads it; the version makes a verdict explainable |
| Short-window counts | dimension, key, 60 one-second and 10 one-minute buckets | Counting service memory only | Refills within 10 minutes if lost |
| Long-window increment | dimension, key, minute bucket, delta | Kafka, keyed by `(dimension, key)` | Routes every count for a key to one owner |
| Long-window counts | dimension, key, 60 one-minute and 24 one-hour buckets | Kafka Streams state store (RocksDB), with changelog and standby | 24 hours of state cannot be rebuilt by replay in any useful time |
| Flag | dimension, key, rule id, expires at | Compacted Kafka topic, and in memory in every filter pod | Every reader holds the whole set |
| Correction | event id range or key and window, new verdict | Kafka | Billing applies it before it closes |
| Rule set | version, rule text, compiled form | Rules API store, published on a compacted topic | One version is live everywhere at a time |

### How big the count state gets

Each tier keeps only the precision its rules need. One-second buckets for 24 hours would be 86,400 per key; the long-window tier keeps 84.

Most keys are the long tail, a user or device seen once or twice. A key starts as a small record of its last few timestamps and becomes a full bucket ring only once it passes a few events. Keys with nothing in their tier's longest window are dropped.

> state = active keys in the tier's longest window × (small share × 64 bytes + full share × bytes per full key)

Worked example, with assumed key counts to replace by measurement:

| Tier | Active keys (assumption) | Full share | Bytes per full key | State |
| --- | --- | --- | --- | --- |
| Short window, 10 minutes, user and IP | 20 million | 20% | about 350 | about 2.4 GB in all |
| Long window, 24 hours, four dimensions | 500 million | 10% | about 450 | about 51 GB, 102 GB with standbys |

The prototype in section 12 measured 624 bytes per full short-window key, not 350, because an open-addressing map at most half full reserves bucket space for its empty slots too. Keep the buckets in a separate array indexed only by occupied keys, or budget for twice the estimate.

The short tier fits in memory on a handful of pods. The long tier is why it uses a disk-backed store: 102 GB is about 10 GB of local disk per pod across 10 pods, with the hot keys in RocksDB's block cache.

## 5. The core flow, from start to finish

**Owner points**

- TODO: The one journey that matters most.

```mermaid
sequenceDiagram
  participant EC as Event collector
  participant F as Filter service
  participant C as Counting service
  participant K as Kafka
  EC->>F: filterEvents(batch of 100)
  F->>F: Stateless rules and flag lookups (evaluation pool)
  F->>C: Increment and read short windows, one call per owning instance
  C-->>F: Counts
  F->>F: Count rules (evaluation pool)
  F-->>EC: Verdicts
  EC->>K: Events with verdicts
  F--)K: Long-window increments, combined, async
  K->>K: Long-window counter updates, flags, corrections
```

**Draft**

Proposal. A collector sends a batch of about 100 events (assumption). The filter:

1. Decodes the batch on a Netty thread and hands it to the evaluation pool.
2. Runs the stateless rules and the flag lookups. Most invalid events stop here, and flagged keys skip counting.
3. Groups the remaining increments by owning counting instance and sends one call to each, with a 5 ms timeout (target).
4. Runs the count rules on the answers and returns the verdicts.
5. Adds the long-window increments to a per-thread combiner, which a background thread flushes to Kafka once a second.

When the counting service is slow or down, step 3 times out and the filter answers from steps 2 and 4 without the count rules, marking those verdicts as partial. The caller is never blocked past its budget. The long-window tier still sees every event, so a burst missed in the call is caught by corrections.

When a whole batch fails (a decode error, a rule that throws), the filter returns "unevaluated" for the affected events rather than an error. The collector stores them as such, and a replay job evaluates them later.

### What goes wrong in production

| Problem | What you see | What the design does |
| --- | --- | --- |
| Kafka producer blocks a Netty thread | Filter p99 jumps whenever the Kafka cluster is slow, though Kafka is "async" | `send()` blocks for up to `max.block.ms` (a minute by default) when its buffer is full or metadata is missing. Only the background flusher calls it, with `max.block.ms` near zero; a full buffer drops long-window increments and counts the drop, never stalls the call |
| Counting table grows under load | Calls to one counting shard stall for tens of milliseconds at a time | A hash table that doubles copies every bucket ring on the one thread that owns those keys. Pre-size each shard for the active keys in its longest window, and evict idle keys by generation: two tables, the older one dropped every 10 minutes. Never grow on the hot path |
| Counting instance restarts | Short-window counts for its keys reset; a burst on those keys passes for a few minutes | Accepted by design: short windows refill within 10 minutes, and the long-window tier catches what passes |
| Slow counting instance | Every filter call touching its keys waits | 5 ms timeout, partial verdicts, and ejection of a failing instance from the hash ring |
| Retry storms from collectors | A slow filter gets retried and gets slower | Finagle retry budgets on the collector side; the filter rejects early with a concurrency limit, and a rejection is a nack the client can retry elsewhere |
| JIT cold start | A new pod's first minute runs interpreted code and blows the p99 | Warm the pod with recorded traffic before readiness passes |
| GC pauses | p99 spikes in step with collections | Low-pause collector, and allocation per event measured and kept down (section 11) |
| CPU throttling | p99 spikes with average CPU well under the limit | Exclusive cores and threads sized to them (section 11) |
| Catch-up false positives | After a lag, the long-window counter drains a backlog in seconds; counted by arrival time, every key would look like an attack | Count by the event's server-side timestamp, never arrival time or the client's clock, which an attacker controls |
| Rebalance storms on deploy | Each rolling restart moves long-window partitions and stalls flags | Static membership (`group.instance.id`) and the cooperative sticky assignor; standbys so a move lands on a warm copy |
| Flag flapping | A flag expires, the bot resumes, gets flagged again, repeats | Each repeat flag on the same key doubles its expiry, up to a cap |
| Bad rule rollout | A new rule rejects a large share of real traffic | Shadow mode first: the new version evaluates a copy of live traffic and the diff is reviewed before activation. Rollback is one call |

## 6. The algorithms, step by step

**Owner points**

- how to design for the java threading, concurency ...
- TODO: The hard problems.

**Draft**

Proposal. Four hard problems: threading in a Finagle service on the hot path, thread-safe counts, counting across all pods, and hot keys.

### Threading: Finagle's I/O threads are not your threads

Finagle runs one fixed pool of Netty I/O threads shared by every client and server in the process, and by default it runs your code on them: `Service.apply` and every Future callback. A connection is pinned to one I/O thread for life. Finatra is built on Finagle, so the same holds for a Finatra controller.

With the filter on the request path, that matters on every call. Evaluating 100 events at an assumed 50 µs each is 5 ms of CPU. Done on an I/O thread, it stalls every other connection pinned to that thread for 5 ms. So:

| Work | Runs on | Size, for an 8 vCPU filter pod |
| --- | --- | --- |
| Decode, encode, socket reads and writes | Finagle Netty workers | 2, set with `com.twitter.finagle.netty4.numWorkers` |
| Rule evaluation | A fixed evaluation pool with a bounded queue | 6 |
| Long-window flush to Kafka | One background thread | 1 |
| Flags topic consumer | One thread | 1 |
| Timers | Finagle's timer | Shared; keep timer work tiny |

The trap is step 4 of the flow. The counting call's response arrives on a Finagle client I/O thread, and a callback chained onto it runs there too. If the count rules run in that callback, the evaluation has quietly moved back onto an I/O thread. Each stage must hop back to the evaluation pool explicitly, with `FuturePool` on the evaluation executor, or the whole process can use Finagle's experimental offload (`com.twitter.finagle.offload.numWorkers`), which runs application code and callbacks off the I/O threads.

I'd use the explicit pool on the filter. It makes every hop visible in code review, and the bounded queue gives a clean overload signal: when it is full, the filter rejects at once instead of queueing past the caller's deadline.

The pre-bid check is the exception. Its work is one hash lookup, a few microseconds, so it runs on the Netty thread with no hop at all.

Virtual threads don't change this picture. They make blocking code cheap to run concurrently. This service is asynchronous already, and its expensive part is CPU, which no kind of thread makes cheaper.

### Keeping counts thread-safe

The rule is one writer per piece of state. Readers on other threads go through safe publication, never a lock on the hot path.

- **Short-window counts in the counting service.** Calls arrive on several Netty threads at once, so the instance splits its keys into shards, one per core, and gives each shard one thread and a queue. A Netty thread puts the request's increments on the owning shard's queue and returns a Future; the shard thread applies them to plain `int` arrays and completes the Future. No locks, no atomics, and a hot key only ever touches one thread.
- **Long-window counts.** Each Kafka Streams task owns one partition and one stream thread runs it, so the state store has one writer.
- **Kafka clients.** A `KafkaConsumer` is not thread-safe, so each consuming thread owns its own. A `KafkaProducer` is thread-safe and one shared instance is usually faster than several.
- **Flag set.** One writer (the flags consumer) and many readers (evaluation threads, pre-bid on Netty threads). A `ConcurrentHashMap` keyed by a 64-bit hash of `(dimension, key)` gives lock-free reads. Expiry is checked on read and swept by the writer.
- **Rule set.** An immutable compiled rule set behind one `volatile` reference, swapped whole. A batch reads it once, so it never sees two versions.
- **Long-window combiner.** One per evaluation thread, handed to the flush thread by swapping in an empty one. Never written by two threads.
- **Metrics.** `LongAdder`, not `AtomicLong`. Dozens of threads incrementing one atomic counter bounce a single cache line between cores.

The alternative, a shared `ConcurrentHashMap` with `compute` per key written by any Netty thread, works until an attack, and then every request for the hot key contends on one map bin. Sharding by thread removes the contention instead of tuning it.

### Counting across all pods: route, don't sync

No count is ever synchronised between pods. Each key has exactly one owner, so its global count lives in one place.

- **Short windows.** The filter uses Finagle's partition-aware ThriftMux client with consistent hashing, so each key always goes to the same counting instance, and a batch becomes one call per instance it touches. The partitioning APIs are marked experimental in the Finagle docs, so pin the Finagle version and test resharding. Finagle's default balancer, power of two choices, is not key-aware and would scatter one key's counts across instances.
- **Long windows.** Increments are keyed by `(dimension, key)`, so Kafka sends them all to one partition, owned by one stream task.

The alternative I'd pass on is a shared counter store, an `INCR` per event in a distributed cache. That is up to 2.4 million writes a second, a network hop for each, and every hot key landing on one shard of the cache. It is the same ownership problem moved into a system you can't tune.

### Hot keys

A hot key lands on one counting shard and one long-window partition, and adding pods does nothing for either.

The defences, cheapest first:

1. **Skip flagged keys.** A flagged key's events are judged by the flag and send no increments until it expires. The hottest keys are nearly always the attackers, so this removes most hot-key load on its own.
2. **Combine before sending.** A filter call sends at most one increment per key per batch to the counting service, and each evaluation thread flushes at most one long-window increment per key per second. With 96 evaluation threads, a key gets at most 96 long-window increments a second, whether it saw a thousand events or a million.
3. **Spread the hash ring.** Consistent hashing with many virtual nodes per instance (Finagle's default is 160) keeps a few hot keys from landing on one pod.
4. **Salt what is left.** When one key still dominates a shard, split it into a few salted sub-keys and sum them on read. The ad dimension is the usual case: a large campaign is legitimately hot.

A big botnet has the opposite shape: millions of lukewarm keys. It does not make a hot shard. It makes the flag set grow in every filter pod at once, a correlated memory failure. Cap the flag set per pod, keep the highest-scoring keys when full, and alert well before the cap.

### Corrections from long windows

When a key crosses a 24-hour threshold, its earlier events in that window already got "valid" verdicts. The long-window counter emits a correction naming the key and window, and billing reclassifies those events before it closes. The real-time verdict is the fast first answer; the correction is the complete one.

## 7. Read and query paths

**Owner points**

- TODO: What people look up or watch.

**Draft**

Proposal.

### Pre-bid check

The ad server asks whether a user, IP or device is flagged. The filter answers from its in-memory flag set, so a check is a hash lookup and the answer is at most a few seconds stale. On a missed deadline, the ad server serves the ad anyway: blocking real users costs revenue on every request, and the event will still be filtered and corrected for billing.

A new filter pod reports ready only after it has caught up on the flags topic and warmed up. A pod that answers from an empty flag set says "not flagged" to everything.

### Analyst lookups

An analyst asks why a key was flagged. The flag carries the rule id. The counting service and the long-window counter both answer a debug read of a key's current windows; anything older comes from the labelled events.

## 8. Security, abuse and privacy

**Owner points**

- TODO: Who might cheat or misuse it, and what data is sensitive.

**Draft**

Proposal.

| Risk | What the design does | What stays unsolved |
| --- | --- | --- |
| Attackers probe the thresholds | Rules and thresholds are never exposed; flags expire rather than being lifted on demand | A patient attacker staying just under every threshold |
| Attackers forge timestamps | Windows use server-side time only | |
| A bad rule rejects real traffic | Shadow mode before activation; one-step rollback | Rules that are only wrong for one segment |
| IPs and device ids are personal data | Counts and flags expire within 24 hours; nothing keyed by them is kept longer | Retention of raw events follows the platform's policy |
| Rules API misuse | Authenticated, audited writes; every rule set version kept | |

## 9. The API

**Owner points**

- TODO: The main operations.

**Draft**

Proposal.

| Operation | Direction | Input | Result | Safe to repeat |
| --- | --- | --- | --- | --- |
| `filterEvents` (Thrift) | Collector to filter | batch of events | verdict per event, partial flag | Yes; counts may double on a retry, within the margin of the thresholds |
| `checkRequest` (Thrift) | Ad server to filter | user, IP, device | verdict and reason | Yes |
| `incrementAndGet` (Thrift) | Filter to counting service | keys and deltas for one instance | current short-window counts | No; the filter does not retry it |
| `PUT /rules/{version}` | Analyst to rules API | rule set text | compile errors or accepted version | Yes, by version |
| `POST /rules/{version}/shadow` | Analyst to rules API | version | diff report against the live version | Yes |
| `POST /rules/{version}/activate` | Analyst to rules API | version | active version | Yes |

## 10. Technology choices

**Owner points**

- also with finagle, Finatra

**Draft**

Proposal.

### Do we need a message queue? Yes, behind the decision

Kafka stays off the call path and does four jobs there: it stores the labelled events, carries long-window increments to their one owner, delivers flags and rule sets to every pod, and lets the long-window tier fall behind and catch up without losing anything. Without it, the long-window counter would need its own durable intake, and corrections would need their own delivery.

### Do we need a cache? Only in process

The flag set, the rule set and reference data (data-centre IP ranges, known bot user agents) are in-process replicas, not read-through caches. Every pod holds the whole set, so a lookup never misses and never leaves the process. A distributed cache would add a network hop to millions of lookups a second.

The trigger that changes this is the flag set outgrowing pod memory. Even then, the next step is a Bloom filter in process in front of a remote store: most keys are not flagged, the filter answers "definitely not" locally, and only the small flagged share goes remote.

### Do we need a key-value store? Not a separate one

A compacted Kafka topic keeps at least the last value for every key, and Kafka documents it for restoring state after a crash, so the flags topic is already what a new pod rebuilds from. The 24-hour counts do need a disk-backed store, and Kafka Streams provides one per task: RocksDB, with a changelog topic and a standby. A separate key-value service would be one more system holding data that already has a home. It comes back if analysts need history the topics no longer hold, off the hot path.

### The rest

| Need | Choice | Alternative | Why |
| --- | --- | --- | --- |
| RPC servers and clients | Finagle, ThriftMux | gRPC on Netty | Timeouts, retry budgets, nacks, partition-aware routing and many requests over one connection come built in |
| Service framework | Finatra | Plain TwitterServer | Routing, validation and dependency injection on top of Finagle, with Finagle's threading model unchanged |
| Long-window counting | Kafka Streams with RocksDB stores | Hand-written consumers with snapshots | Changelogs, standbys and partition ownership come with it |

Finagle defaults that matter here, from its docs:

- A client's request timeout is unbounded by default. Set one on every client; the filter's call to the counting service gets 5 ms.
- Retries draw from a budget of about 20% of requests plus 10 a second. Keep it on the collectors; turn retries off on the counting call, where a late answer is worth nothing.
- A server's concurrency limit is off by default. Turn it on for the filter so overload is rejected at once with a nack.
- The partition-aware client does not eject a failing instance by default. Turn ejection on, so a dead counting instance's keys move to its neighbours and start counting from zero.

## 11. Scale on demand

**Owner points**

- walk through how to design and tune it from a single pod (enable threads in linux os)
- TODO: What you expect to grow first.

**Draft**

Proposal. Start with one pod, make the platform stop fighting it, find its ceiling by measurement, and only then multiply it.

### Step 1: the pod spec

A default pod spec and a default JVM image are tuned for sharing a node politely, not for a latency-bound service at full load. The settings that matter:

- **Guaranteed QoS with whole CPUs.** Set requests equal to limits for CPU and memory, with an integer CPU count. With the kubelet's `static` CPU manager policy, such a container gets exclusive cores, so it is never throttled by the CFS quota or descheduled for a neighbour. The default policy is `none`, so this is a node-level change to ask for.
- **Without exclusive cores, keep runnable threads at the core count.** Under a CPU limit, a pod with more busy threads than cores burns its quota early in each period and then sits throttled. That shows up as p99 spikes and timeouts with average CPU well under the limit.
- **Process limits.** A Java thread is a Linux task. The pod's pid limit and the `nproc` limit cap how many the JVM can start, and the failure, `OutOfMemoryError: unable to create native thread`, comes under load, not at startup. About 40 threads per pod is nowhere near a sensible limit; a thread-per-request design would be.
- **File descriptors.** Check `ulimit -n` inside the container. ThriftMux carries many requests over a few connections, which keeps this low.
- **Sysctls.** `net.ipv4.ip_local_port_range` is a safe sysctl a pod can set. `net.core.somaxconn` is not: the cluster admin must allow it per node with the kubelet's `--allowed-unsafe-sysctls`. With multiplexed connections, neither usually needs changing.
- **Readiness.** Ready only after the flags topic is caught up and the JIT is warm. Drain on shutdown with a grace period longer than the longest call.
- **Spread.** Topology spread across zones, and a disruption budget so a node drain never takes out a large share of the filter at once.

### Step 2: the image and the JVM

The JVM is container-aware by default on Linux: it reads the pod's CPU and memory limits. What it does with them is the problem.

- **Heap.** By default the maximum heap is 25% of the container's memory, a quarter of what you paid for. Set `-XX:MaxRAMPercentage` to about 60 to 70, leaving the rest for Netty's direct buffers, thread stacks, metaspace, the code cache and, on long-window pods, RocksDB.
- **Fixed heap.** Set the initial heap equal to the maximum and add `-XX:+AlwaysPreTouch`, so the heap is faulted in at startup, not during the first traffic peak.
- **CPU count.** Set `-XX:ActiveProcessorCount` to the pod's CPUs. It decides the size of GC and `ForkJoinPool` threads, and Netty and Finagle size their defaults from it. Then set every pool in the tables above explicitly anyway.
- **Collector.** On the filter and counting service, a low-pause collector: Generational ZGC (`-XX:+UseZGC`, plus `-XX:+ZGenerational` on JDK 21). It trades some CPU and heap headroom for pauses short enough to disappear inside a 20 ms budget. On the long-window counter, which is judged on throughput, G1 is the simpler choice.
- **Allocation.** At this rate GC cost is bytes allocated per event. Decode into reused buffers, keep counts in primitive arrays, avoid boxing in the flag and count maps, and measure allocation per event with a profiler before tuning the collector.
- **Exit on OOM.** Let an out-of-memory error kill the process, so Kubernetes restarts a clean pod instead of leaving a half-alive one in the ring.
- **Native transport.** Finagle uses Linux's native epoll transport by default when it is available. Use a glibc-based image and check the startup log that it loaded, rather than silently falling back to the JDK's.
- **Always-on profiling.** Keep a low-overhead flight recording and GC logs running, so the first production spike is diagnosable without a redeploy.

### Step 3: threads in each pod

Thread count matters less than busy threads per core.

| Pod | Busy threads | Other threads | Total |
| --- | --- | --- | --- |
| Filter, 8 vCPU | 6 evaluation, 2 Netty | flush, flags consumer, Kafka producer sender, timer, GC, JIT | about 35 |
| Counting service, 4 vCPU | 3 shard threads, 1 Netty | timer, GC, JIT | about 20 |
| Long-window counter, 4 vCPU | 3 stream threads | RocksDB flush and compaction, Kafka clients, GC, JIT | about 30 |

Six evaluation threads on eight cores, not eight, leaves room for the Netty threads, the Kafka sender and the collector.

### Step 4: how many pods

The number that decides everything is CPU time per unit of work. Measure it on one pod with production-shaped traffic, then:

> pods = load × CPU seconds per unit ÷ target utilisation ÷ cores per pod

Worked example, with assumed costs to replace by measurement:

| Tier | Load | CPU per unit (assumption) | Cores at 100% | At 50% | Pods |
| --- | --- | --- | --- | --- | --- |
| Filter | 600K events/s, plus 200K checks/s | 100 µs per event, 20 µs per check | 64 | 128 | 16 × 8 vCPU, 8 GiB |
| Counting service | 1.2M increments/s on two dimensions, in 24K calls/s | 2 µs per increment, 50 µs per call | 4 | 8 | 4 × 4 vCPU, 8 GiB, the minimum for spread |
| Long-window counter | 1M increments/s after combining | 20 µs per increment | 20 | 40 | 10 × 4 vCPU, 8 GiB, 50 GB local SSD |

That is 30 pods and about 200 vCPUs, plus the Kafka cluster, sized on its own.

The 100 µs per event is unverified in either direction. The prototype in section 12 showed that rule evaluation is not where the cost is: 5,000 rules took single-digit microseconds per event. It left out decode, the network, Thrift and Finagle, so only a real pod can say what an event costs end to end. If collectors sent single events instead of batches of about 100, the filter would serve 600K calls a second instead of 6K, and the per-call cost of Finagle and Thrift would add whole pods. Batching at the collector is the cheapest capacity in the design.

### Step 5: partitions, the one thing sized up front

Adding pods is cheap. Adding partitions to the long-window increments topic is not: it changes which partition owns a key, and 24 hours of state would have to move. That is the one place I'd over-provision on day one: 256 partitions, so stream tasks can spread far beyond the 30 threads the tier starts with.

### Step 6: multiply

| Trigger | Next step | What it costs |
| --- | --- | --- |
| Filter evaluation queue rejecting at peak | Add filter pods | More pods; nothing else changes |
| Counting call p99 near its 5 ms timeout | Add counting instances | Keys on the moved ring segments restart from zero, refilled within 10 minutes |
| One counting shard saturated by a key | Salt that key | A sum on read |
| Long-window lag growing at peak | Add stream pods, up to the partition count | Standbys rebuild on the new pods |
| Long-window disk near its limit | Count-min sketch for the long tail, exact counts only past a few events | Approximate counts for low-volume keys |
| Flag set near the per-pod cap | Bloom filter in process, flagged keys in a remote store | A network hop for the flagged share |

## 12. Checking that it works

Proposal.

- **One pod.** Find its ceiling with production-shaped traffic: CPU and bytes allocated per event, p99 at 50% and 80% CPU, and throttled periods from the cgroup. Put the real numbers into section 11.
- **Load.** Replay a peak hour at 1x and 2x against a staging copy. Filter p99 and the share of partial verdicts are the pass criteria.
- **Kafka slowness.** Throttle the Kafka cluster during a load test. Filter p99 must not move; only dropped long-window increments should rise.
- **Catch-up.** Stop the long-window counter for 10 minutes during a replay and restart it. No flags may appear that a run without the stop did not produce.
- **Concurrency.** A test that asserts no count or rule state is reachable from more than one writer thread, and a rule swap under full load.
- **Failure drills.** Kill a counting instance during an attack replay and measure what passes. Do a rolling restart of every tier at peak.

### What a prototype showed

A throwaway prototype of the filter's threading and the counting shards, in plain Java with no dependencies, is on the [`prototype/event-filter`](https://github.com/dai-3235/docs/tree/prototype/event-filter/prototypes/event-filter) branch. It leaves out the network, Thrift, Finagle and Kafka, so it checks the concurrency design and the cost of the rule work, not the platform. One run on a 10-core laptop, plus a control run with the counting tables pre-sized:

| Question | Result | What it changes |
| --- | --- | --- |
| Does the bucket ring count correctly, with late events? | 0 mismatches against a slow reference over 8,000 queries | Nothing |
| Do single-writer shards lose updates? | None; a shared store without locks lost about 320,000 of 1.6 million | Nothing; the unlocked version shows why the rule exists |
| Single-writer shards against lock stripes | 12.6M against 9.7M increments a second with even keys; 30.9M against 20.1M with 90% hot keys | Confirms the choice, and the gap widens under attack |
| Cost of rule evaluation | 0.14 µs per event with 50 rules; single-digit µs with 5,000 | Rules are not the cost; the end-to-end cost per event is still unmeasured (section 11) |
| Does evaluating on the I/O threads hurt? | Not with cheap rules. With 5,000 rules at 200K events a second, evaluation on 2 I/O threads had p99 7.7 ms; the design's 2 I/O plus 6 evaluation threads 2.2 ms; evaluation on 6 I/O threads 1.85 ms | In the prototype the harm is CPU work squeezed onto a small pool. Finagle's extra cost, a connection pinned to one I/O thread that also does its network work, is not modelled; that argument rests on Finagle's docs |
| What made p99 spike? | Every spike, 133 to 153 ms, came in a run where a counting table resized. With the tables pre-sized, no resizes and no spike | A new row in the production table (section 5) |
| Memory per short-window key | 624 bytes, about twice the estimate | Section 4 |

Every figure is one run on one laptop, and the laptop's efficiency cores made low load look slower than high load. Run it three times, then run its load test against a real pod.

## 13. Limits of this design

- A burst on keys owned by a restarting counting instance passes for up to 10 minutes; the long-window tier and corrections catch it later.
- Retried calls may double-count a few short-window increments.
- Long-window flags arrive seconds late; their effect on earlier events comes through corrections, not verdicts.
- Threshold rules catch volume, not a careful adversary spread thin across many keys.
- Every per-event cost, key count and pod count above is an assumption until one pod is measured.

## How this compares

Four published systems that count at scale, and what each says about this design. The "What it does" column uses only what the source states; the last two columns are this design's reading of it.

| System | What it does | What it confirms | What it changes |
| --- | --- | --- | --- |
| Netflix's distributed counter abstraction (2024) | Offers a best-effort counter on EVCache (memcached), for low latency and cost but with no idempotency, so retries are unsafe, and an eventually consistent counter that logs every increment as an event in Cassandra, keyed by event time and event id for idempotency, and rolls them up in the background a few seconds behind now. The post weighs and rejects two simpler designs for durable counts: aggregating in each instance's memory, which loses counts on restart, and partitioning counters by key on Kafka, which delays counts behind a busy partition and cannot audit or recount once pre-aggregated. About 75,000 count requests a second globally, single-digit millisecond latency | Two tiers that trade accuracy for speed, as here. The two designs Netflix rejects for durable counts are exactly this design's two tiers: in-memory counting for short windows, Kafka partitioned by key for long ones | Netflix rejects them because its counts must be durable and auditable. A fraud threshold need not be: losing a pod's last few minutes of counts lets some abuse through once, and the long tier's changelog keeps its counts across restarts. If exact counts ever matter, an idempotency key per `filterEvents` batch, as Netflix keys each increment, would stop retried calls double-counting |
| Uber's ad event processing (2021) | Aggregates ad events in one-minute tumbling windows on Flink and Kafka with exactly-once semantics: transactional writes, `read_committed` reads and checkpoints every 2 minutes, because double-counted clicks overcharge advertisers. Each aggregate carries a UUID that downstream stores use to deduplicate | Kafka for the slow, durable path, with windows on server-side time buckets | This design is at-least-once because its counts are fraud thresholds, not invoices. Its corrections do reach billing, so each correction needs a unique id that billing deduplicates on, as Uber's aggregates have |
| Cloudflare's rate limiting (2017) | Counts in an isolated system inside each data centre, because sending every counter to one central point has far too much latency. It keeps counters in memcache and approximates a sliding window from two fixed-window counters, wrongly allowing or limiting 0.003% of 400 million requests in their analysis. Increments are asynchronous, and mitigation state is cached in server memory | Count near the traffic, never centrally on the request path; keep the decision (flags) in local memory | The short tier could keep two counters per key instead of 70 buckets, about 35 times less memory for a small, measured error. That is the next step when short-window memory becomes the limit |
| Envoy's rate limit service (open source) | A Go and gRPC service on the request path with counters in Redis and per-second to per-day limits. It optionally keeps a local cache of keys already over the limit, so it stops reading Redis for them. On a missed deadline it returns an error and the caller applies its failure mode, allowing the request by default | Fail open on the request path; remember locally which keys are already over the limit, the same idea as the in-memory flag set and skipping flagged keys here | A shared Redis store is the right design at moderate rates, and much simpler. This design's single-writer counting service is only worth it at rates where Redis round trips and hot Redis shards become the bottleneck |

The pattern across all four: nobody puts an exact, globally consistent count on the request path. They either count locally and accept a small error, or count durably and accept delay. This design does both, split by window length.

## Open questions

- Do collectors send batches, and of roughly what size? Section 11 shows why it matters.
- Do collectors write events with verdicts to Kafka, as drafted, or does the filter write them?
- Which dimensions need short-window counts inside the call? The draft assumes user and IP.
- Is the 10-minute boundary between the two counting tiers right for the rules in use?
- Replace or confirm the targets in section 2 and the assumed costs and key counts in sections 4 and 11.
- Sections 1, 7 and 8 are thin for a 45 minute walk. Merge them into Requirements and Workflows, as in other system design posts?

## What to do on Monday

1. Inside a running pod, read the CPU count, maximum heap and pid limit the JVM actually sees. If the heap is a quarter of the pod's memory, that is the first fix.
2. Measure CPU time and bytes allocated per event on one pod. Every capacity number follows from those two.
3. Find every place your Finagle service does real work in a Future callback or `Service.apply`, and move it to an explicit pool. Then put a timeout on every client that has none.

## Related

TODO: Link the matching doc or post.

## Sources

- Netflix's distributed counter abstraction: https://netflixtechblog.com/netflixs-distributed-counter-abstraction-8d0c45eb66b2
- Uber, Real-Time Exactly-Once Ad Event Processing with Apache Flink, Kafka, and Pinot: https://www.uber.com/en-US/blog/real-time-exactly-once-ad-event-processing/
- Cloudflare, Counting things, a lot of different things: https://blog.cloudflare.com/counting-things-a-lot-of-different-things/
- Envoy rate limit service README: https://github.com/envoyproxy/ratelimit
- Finagle, Threading Model: https://twitter.github.io/finagle/guide/ThreadingModel.html
- Finagle, Flags (`netty4.numWorkers`, `netty4.useNativeEpoll`, offload): https://twitter.github.io/finagle/guide/Flags.html
- Finagle, Clients (timeouts, retry budgets, load balancers): https://twitter.github.io/finagle/guide/Clients.html
- Finagle, Servers (concurrency limit, rejection): https://twitter.github.io/finagle/guide/Servers.html
- Finagle, ThriftMux Partition Aware Client: https://twitter.github.io/finagle/guide/PartitionAwareClient.html
- Finatra user guide: https://twitter.github.io/finatra/user-guide/
- Kafka, producer configs (`max.block.ms`, `buffer.memory`): https://kafka.apache.org/44/configuration/producer-configs/
- Kafka, consumer configs (`group.instance.id`, `partition.assignment.strategy`): https://kafka.apache.org/44/configuration/consumer-configs/
- Kafka, KafkaConsumer and KafkaProducer thread safety: https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html and https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html
- Kafka, design (log compaction): https://kafka.apache.org/44/design/design/
- Kafka Streams, architecture and state stores: https://kafka.apache.org/44/streams/architecture/ and https://kafka.apache.org/44/streams/developer-guide/processor-api/
- Kubernetes, CPU management policies: https://kubernetes.io/docs/tasks/administer-cluster/cpu-management-policies/
- Kubernetes, Pod quality of service classes: https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/
- Kubernetes, Using sysctls in a cluster: https://kubernetes.io/docs/tasks/administer-cluster/sysctl-cluster/
- Kubernetes, Process ID limits and reservations: https://kubernetes.io/docs/concepts/policy/pid-limiting/
- Java 21, the `java` command (`MaxRAMPercentage`, `ActiveProcessorCount`, `AlwaysPreTouch`, container support): https://docs.oracle.com/en/java/javase/21/docs/specs/man/java.html
