---
title: "Design a real-time event filter at 600K events per second"
description: "A system design of a real-time ad event filter at 600K events per second: one pod first, JVM and Finagle threading, then measured steps out."
pubDate: 2026-12-13
kind: technical
tags: [system-design, concurrency, jvm]
draft: true
protected: false
---

An advertiser pays for every impression and click, and some of those come from bots, click farms and scripted accounts. If the bad events reach billing, the advertiser pays for nothing and stops trusting the numbers. The filter has to label every ad event as valid or invalid within seconds, while the stream peaks at 600,000 events per second.

This post designs that filter on the JVM with Finagle and Finatra. It starts with a single pod: what the Linux box, the JVM and Finagle's threads have to agree on before one instance runs well. Then it scales out only as far as measurements demand. It is a design with labelled targets and assumptions, not a report on a running system.

## 1. Purpose and users

**Owner points**

- TODO: What the system is for, who uses it, and which user comes first.

**Draft**

Proposal. The filter exists so that billing and reporting only count events a person plausibly caused.

| User | What they need | When |
| --- | --- | --- |
| Billing and reporting pipelines | A label on every event, with a reason | Seconds after the event |
| Ad server | A yes or no on "is this request likely a bot?" before it picks an ad | Inside the ad request, a few milliseconds |
| Integrity analysts | Rule changes that go live without a deploy, and the counts behind a decision | Minutes |

I'd serve billing first. The pre-bid check saves serving cost but needs the post-hoc filter's counts to work at all, so it is the second step, not the first.

## 2. Requirements

**Owner points**

- design large scale in social media with 600K qps
- TODO: The few things it must do, and what it must never get wrong.

Proposal. The 600K figure is events per second flowing into the filter, not synchronous request QPS. Every other target below is a placeholder for the owner to confirm or replace.

### Functional requirements

1. Read every ad event (impression, click, video view, engagement) from the event stream and emit it again with a label: valid, or invalid with the rule that fired.
2. Count events per key over sliding windows on several dimensions: user, IP, device and ad.
3. Flag a key when its count breaches a rule's threshold, and label that key's later events by the flag.
4. Evaluate rules written in a small expression language, and load a new rule set without a restart.
5. Answer a pre-bid check from the ad server: is this user, IP or device currently flagged?

### Non-functional requirements

| Quality | Target | Why it matters |
| --- | --- | --- |
| Throughput | 600K events per second at peak (target), run at no more than 50% CPU | The other half is for attack surges and for catching up after an outage |
| Label latency | p99 under 5 seconds from event to label (target) | Billing and pacing read labels in near real time |
| Pre-bid check | p99 under 10 ms inside the ad request (target) | It spends from the ad server's own deadline |
| Durability | No event leaves the filter unlabelled; at-least-once | A missing label is a billing gap |
| Rule changes | Live in under a minute, atomically | Attacks change faster than deploys |

### Out of scope

Machine-learned fraud models, account-level spam enforcement, refunds to advertisers, and the dashboards analysts use to write rules.

## 3. The system in one picture

**Owner points**

- TODO: The parts you already have in mind.

```mermaid
flowchart LR
  E["Ad events<br/>Kafka, spread evenly"] --> F["Filter workers<br/>rules, labels"]
  F --> L["Labelled events<br/>Kafka"]
  F --> I["Count increments<br/>Kafka, keyed by dimension and key"]
  I --> C["Counter workers<br/>Kafka Streams, windowed state"]
  C --> G["Flags<br/>compacted Kafka topic"]
  G --> F
  G --> P["Pre-bid check<br/>Finatra Thrift"]
  AS["Ad server"] --> P
  R["Rules API<br/>Finatra HTTP"] --> F
```

**Draft**

Proposal. The one idea to say out loud: **every piece of mutable state has exactly one thread that writes it.** That is what lets this run at 600K events per second without a lock on the hot path, and without any pod having to agree with any other pod about a count.

- **Filter workers** consume the event stream, apply the stateless rules (bad IP ranges, malformed events, known bot user agents), look up flags in memory, and emit the labelled event. They also emit one count increment per dimension.
- **Counter workers** each own a slice of keys and keep the sliding windows for them. Splitting them from the filter is what lets one event count on four dimensions without four network calls.
- **Flags** go out on a compacted topic that every filter and pre-bid pod holds in memory.
- **Pre-bid check** is a small Finatra Thrift service that answers from that in-memory flag set. It does no counting of its own.
- **Rules API** is a Finatra HTTP service that validates, versions and publishes rule sets.

There is no cache tier and no separate key-value store. Section 10 says why, and what would bring them back.

## 4. Data model and stores

**Owner points**

- TODO: The main things to remember and how long to keep them.

**Draft**

Proposal.

| Record | Key fields | Where it lives | Why |
| --- | --- | --- | --- |
| Ad event | event id, server time, user, IP, device, ad, type | Kafka, kept a few days | Replay after a bad rule or a crash |
| Labelled event | event id, label, rule id, rule set version | Kafka | Billing reads it; the version makes a label explainable later |
| Count increment | dimension, key, time bucket, delta | Kafka, keyed by `(dimension, key)` | Routes every count for a key to the one thread that owns it |
| Window counts | dimension, key, per-second and per-minute buckets | Counter worker state store, with a changelog topic | Survives a pod move without replaying a whole window |
| Flag | dimension, key, rule id, expires at | Compacted Kafka topic, and in memory in every reader | Every reader holds the whole set; a new pod rebuilds it from the topic |
| Rule set | version, rule text, compiled form | Rules API store, published on a compacted topic | One version is live everywhere at a time |

### How big the window state gets

A key keeps 60 one-second buckets for short rules and 60 one-minute buckets for rules up to an hour. That is 120 ints, about 600 bytes per key once the JVM's object and map overhead is counted. One-second buckets for a full hour would be 3,600 ints per key, thirty times more, for precision no hourly rule needs.

Most keys are the long tail: a user or device seen once or twice in an hour. A key starts as a small record holding its last few timestamps, and only becomes a full bucket ring once it passes a few events. Keys with nothing in the longest window are dropped.

Memory is then:

> active keys in the longest window × (share of small keys × 64 bytes + share of full keys × 600 bytes) × 2 for a standby copy

Assumption for the worked example: 100 million active keys across the four dimensions in an hour, 80% of them small. That is about 17 GB of live state, 34 GB with standbys, or under 3 GB per pod across 12 counter pods. Replace the key count with a measured one before sizing anything.

## 5. The core flow, from start to finish

**Owner points**

- TODO: The one journey that matters most.

```mermaid
sequenceDiagram
  participant S as Kafka
  participant F as Filter worker
  participant C as Counter worker
  participant G as Flags topic
  S->>F: Batch of events (one partition)
  F->>F: Stateless rules, flag lookup in memory
  F->>S: Labelled events
  F->>S: Count increments, combined per key
  F->>S: Commit offsets after both writes succeed
  S->>C: Increments for keys this worker owns
  C->>C: Add to window by event time, check thresholds
  C->>G: Flag key until expiry
  G-->>F: Flag arrives in memory
```

**Draft**

Proposal. A filter worker pulls a batch from one partition, labels it, writes the labels and the combined increments, and only then commits the offsets.

The order matters. Committing after the writes gives at-least-once: a crash between write and commit replays the batch, so some events get labelled twice and some increments get counted twice. Labels are keyed by event id, so a duplicate label is harmless downstream. A double-counted increment can push a key over a threshold slightly early. I accept that, because thresholds are heuristics with margin, and exactly-once counting would cost a transactional write on every batch at 600K events per second. If the owner's rules need exact counts, this is the decision to revisit.

A flag reaches the filter a second or two after the breach. Events in that gap are labelled valid. That lag is the price of keeping counting off the filter's hot path, and the stateless rules still catch the cheap cases at once.

On a slow downstream, Kafka is pull-based, so a worker that cannot write simply stops pulling. Backpressure is free as long as nothing in the worker buffers without a bound.

### What goes wrong in production

The happy path is the easy part. These are the failures that decide the design.

| Problem | What you see | What the design does |
| --- | --- | --- |
| Catch-up false positives | After a 5 minute lag, the backlog drains in seconds; if windows used processing time, every key on that partition would look like an attack | Count by the event's server-side timestamp, never arrival time or the client's clock. The client clock is attacker-controlled. Increments older than the longest window are dropped |
| Rebalance storms on deploy | A rolling restart moves partitions on every bounce; counter state moves with them and flags stall | Static membership (`group.instance.id`) so a restarting pod keeps its partitions; the cooperative sticky assignor so a rebalance moves only what must move |
| Slow state rebuild | A counter pod dies and its replacement replays a whole window of increments before it can flag anything | State stores with changelogs, plus one standby replica per task, so failover lands on a warm copy |
| Stuck batch | A batch takes longer than `max.poll.interval.ms` (5 minutes by default); the consumer is declared failed and its partitions move | Bound the time per event; an event that throws or overruns gets a label of "unevaluated" and goes to a dead-letter topic |
| Poison event crash loop | One malformed event kills the worker; the partition moves; it kills the next pod too | The same dead-letter path. A worker never dies on one event |
| GC and CPU throttling | Lag climbs on some pods with average CPU well under the limit | Section 11: allocation per event, threads near core count, and the JVM told its real CPU count |
| Flag flapping | A flag expires, the bot resumes, gets flagged again, and repeats | Each repeat flag on the same key doubles its expiry, up to a cap |
| Bad rule rollout | A new rule labels a large share of real traffic invalid | Shadow mode first: the new version labels a copy of live traffic and the diff is reviewed before activation. A bad version is fixed by activating the previous one and relabelling by replay |
| Replay double-counts | Relabelling a day after a rule fix feeds a day of increments back into live windows | Replays write labels to a relabel output and emit no increments |

## 6. The algorithms, step by step

**Owner points**

- how to design for the java threading, concurency ...
- TODO: The hard problems.

**Draft**

Proposal. Four hard problems: threading on the JVM, keeping counts thread-safe, counting across all pods, and hot keys.

### Threading: decide who owns every thread

Finagle runs one fixed pool of Netty I/O threads shared by every client and server in the process, and it runs your code on them: `Service.apply` and every Future callback. Block one of those threads on JDBC, a file or a long computation and every connection pinned to it stalls, because a connection never moves to another I/O thread. Finatra is built on Finagle, so the same rule holds for a Finatra controller.

So every kind of work gets its own pool, sized for what it does:

| Work | Runs on | Size |
| --- | --- | --- |
| Network reads and writes | Finagle Netty workers | Set explicitly with `com.twitter.finagle.netty4.numWorkers` |
| Rule evaluation and counting (CPU) | One thread per owned partition, each with its own Kafka consumer | Fewer than the cores the pod is given |
| Blocking calls (rule store reads, files) | A bounded `FuturePool` | Little's law: calls per second times seconds each call blocks |
| Timers | Finagle's timer | Keep timer work tiny; it is shared |

Set the Netty worker count explicitly. The Finagle docs give two different defaults on two pages, and in a container the number of CPUs the JVM sees decides it either way. Finagle also has an experimental offload filter, `com.twitter.finagle.offload.numWorkers`, which moves application work off the I/O threads. The docs still say blocking work belongs in a `FuturePool`.

The pre-bid service is the exception that proves the rule. Its work is one in-memory hash lookup, a few microseconds. Running that on the Netty thread is cheaper than handing it to another pool, so it stays there, with no offload.

### Keeping counts thread-safe

The rule is one writer per piece of state. Readers on other threads go through safe publication, never through a lock on the hot path.

- **Window counts.** Each Kafka Streams task owns one partition of the increments topic, and one stream thread runs a task at a time. The buckets are plain `int` arrays with no `volatile`, no atomics, no locks, because nothing else writes them. Debug reads go through Kafka Streams' interactive queries, not by touching the arrays from a Finagle thread.
- **Kafka consumers.** A `KafkaConsumer` is not thread-safe, so each processing thread owns its own. Sharing one across threads is the classic way to get corrupt offsets.
- **Flag set.** One writer (the thread consuming the flags topic) and many readers (filter threads, and Finagle threads in pre-bid). A `ConcurrentHashMap` keyed by a 64-bit hash of `(dimension, key)` gives lock-free reads. Expiry is checked on read and swept by the writer thread, so readers never mutate it.
- **Rule set.** An immutable compiled rule set behind one `volatile` reference. A reload builds the new set off to the side and swaps the reference. Workers read it once per batch, so a batch never sees two versions.
- **Per-batch combining.** A map local to the worker thread, created and discarded per batch. Never shared.
- **Metrics.** `LongAdder`, not `AtomicLong`. Dozens of threads incrementing one atomic counter bounce a single cache line between cores, and at this rate that alone shows up in the profile.

The alternative is shared counters in a `ConcurrentHashMap` with `compute` or `LongAdder` per key, written by any thread. It works, and it puts every hot key behind contention on one map bin or one cache line. Single-writer ownership removes the question instead of tuning it.

### Counting across all pods: route, don't sync

No count is ever synchronised between pods. Each key has exactly one owner, so its global count already lives in one place.

The filter emits increments keyed by `(dimension, key)`. Kafka sends every increment for a key to the same partition, and one counter task owns that partition. The filter's pods never need to know who owns what, and the counters never talk to each other.

Two alternatives, and why I'd pass on them:

- **A shared counter store**, an `INCR` per event in a distributed cache. That is four dimensions times 600K, 2.4 million writes per second before combining, a network hop on the hot path, and every hot key landing on one shard of the cache. It is the same ownership problem, moved into a system you can't tune.
- **A synchronous counting service** that the filter calls over Finagle Thrift with batched increments. It works, and it is a reasonable reading of "a counting service". The client must route by key to the owning instance, which Finagle's default power-of-two-choices balancer does not do. It also gives up the queue's buffering: when a counter instance is slow, the filter waits. I'd take it only if flags had to land in milliseconds rather than seconds.

### Hot keys

A hot key pins one partition, and adding pods does nothing for a single partition. Worse, every other key that hashes there gets late flags too, because the partition is processed in order.

The defences, cheapest first:

1. **Spread the input evenly.** The filter stage has no per-key state, so the events topic is partitioned by event id, not by user. No user, however busy, can make one filter thread hot.
2. **Combine before sending.** Each filter thread sends at most one increment per key per batch. With 90 filter threads and 10 batches a second, a key receives at most 900 increments a second, whether it saw 1,000 events or 100,000. This bounds hot-key load by the number of filter threads, not by traffic.
3. **Stop counting flagged keys.** Once a key is flagged, its events are labelled by the flag and it stops sending increments until the flag expires. The hottest keys are nearly always the attackers, so this removes most of the hot-key load on its own.
4. **Salt what is left.** When per-partition lag alarms on one partition and a single key dominates it, split that key into a few salted sub-keys and sum them at read time. The ad dimension is the usual case: a large campaign is legitimately hot.

A big botnet has the opposite shape: millions of keys, each lukewarm. That doesn't make a hot partition. It makes the flag set grow, in every filter and pre-bid pod at once, a correlated memory failure. Cap the flag set per pod and keep only the highest-scoring keys when it fills, and alert well before the cap.

## 7. Read and query paths

**Owner points**

- TODO: What people look up or watch.

**Draft**

Proposal.

### Pre-bid check

The ad server asks whether a user, IP or device is flagged. The pre-bid service answers from its in-memory copy of the flags topic, so a check is a hash lookup and the answer is at most a couple of seconds stale.

If the check misses its deadline, the ad server serves the ad anyway. Fail open is the right default here: blocking real users costs revenue on every request, and the post-hoc filter will still catch the event for billing.

A new pre-bid pod reports ready only after it has caught up on the flags topic. A pod that answers from an empty flag set says "not flagged" to everything.

### Analyst lookups

An analyst asks why a key was flagged. The flag carries the rule id, and an interactive query on the owning counter task returns the key's current windows. Anything older comes from the labelled event stream.

## 8. Security, abuse and privacy

**Owner points**

- TODO: Who might cheat or misuse it, and what data is sensitive.

**Draft**

Proposal.

| Risk | What the design does | What stays unsolved |
| --- | --- | --- |
| Attackers probe the thresholds | Rules and thresholds are never exposed; flags expire rather than being lifted on demand | A patient attacker staying just under every threshold |
| Attackers forge timestamps | Windows use server-side time only | |
| A bad rule labels everything invalid | Shadow mode before activation; one-step rollback; relabel by replay | Subtle rules that are only wrong for one segment |
| IPs and device ids are personal data | Counts and flags expire within the longest window; nothing keyed by them is kept long term | Retention of the raw event stream follows the platform's policy |
| Rules API misuse | Authenticated, audited writes; every rule set version is kept | |

## 9. The API

**Owner points**

- TODO: The main operations.

**Draft**

Proposal.

| Operation | Direction | Input | Result | Safe to repeat |
| --- | --- | --- | --- | --- |
| `checkRequest` (Thrift) | Ad server to pre-bid | user, IP, device | verdict and reason | Yes |
| `PUT /rules/{version}` | Analyst to rules API | rule set text | compile errors or accepted version | Yes, by version |
| `POST /rules/{version}/shadow` | Analyst to rules API | version | diff report against the live version | Yes |
| `POST /rules/{version}/activate` | Analyst to rules API | version | active version | Yes |
| `GET /counts/{dimension}/{key}` | Analyst to counter | key | current windows and flags | Yes |

`checkRequest` is the only call on a live request path, so it is the only one that needs a deadline and admission control.

## 10. Technology choices

**Owner points**

- also with finagle, Finatra

**Draft**

Proposal.

### Do we need a message queue? Yes

Kafka is the backbone, and it does four jobs nothing else here does. It absorbs surges: an attack can double traffic, and the queue turns that into lag instead of dropped events. It allows replay, which is how a bad rule gets fixed after the fact. It repartitions by key, which is how every count reaches its one owner without any pod talking to another. And it is pull-based, which gives backpressure for free.

Without it, ad servers would push events to the filter over RPC, and a slow filter would push back on ad serving. That is the wrong way round.

### Do we need a cache? Only in process

The flag set and the rule set are in-process replicas, not read-through caches. Every reader holds the whole set, fed by a compacted topic, so a lookup never misses and never leaves the process. That is the only way 2.4 million flag lookups a second stay cheap.

A distributed cache on the hot path would add a network hop to every one of those lookups. The trigger that changes this is the flag set outgrowing pod memory. Even then, the next step is a Bloom filter in process in front of a remote store: most keys are not flagged, the filter answers "definitely not" locally, and only the small flagged share goes remote.

Reference data such as data-centre IP ranges and known bot user agents also lives in process, refreshed on a timer, with IP ranges in a sorted structure for prefix matching.

### Do we need a key-value store? Not yet

A compacted Kafka topic keeps at least the last value for every key, and Kafka documents it for exactly this use: restoring state after a crash. So the flags topic is already the store a new pod rebuilds from, and counter state is covered by Kafka Streams' changelogs and standby replicas. A separate key-value store would be one more system to run, holding a copy of data that already has a home.

It comes back when someone needs point lookups of history the topics no longer hold: an analyst asking about a key from last month, for example. That store sits off the hot path.

### The rest

| Need | Choice | Alternative | Why |
| --- | --- | --- | --- |
| RPC servers and clients | Finagle | gRPC on Netty directly | Per-client timeouts, retry budgets, backup requests and load balancing come built in |
| Service framework | Finatra (HTTP and Thrift) | Plain TwitterServer | Routing, validation and dependency injection on top of Finagle, with Finagle's threading model unchanged |
| Windowed counting | Kafka Streams with state stores | Hand-written consumers with snapshots | Changelogs, standbys and partition ownership come with it |

Finagle defaults that matter here, all from its docs:

- A client's request timeout is unbounded by default. Set `withTimeoutTotal` on every client.
- Retries draw from a budget of about 20% of requests plus 10 retries per second, which stops a slow dependency from turning into a retry storm. Keep it.
- Clients use power of two choices with least loaded by default. It routes around a slow pre-bid pod on its own, and it is not key-aware.
- A server's concurrency limit is off by default. Turn it on for the pre-bid service so overload is rejected quickly, not queued past the ad server's deadline. A rejected request is a nack, which the client may retry on another instance within the budget.

## 11. Scale on demand

**Owner points**

- walk through how to design and tune it from a single pod (enable threads in linux os)
- TODO: What you expect to grow first.

**Draft**

Proposal. Start with one pod, find its ceiling by measurement, and only then multiply it.

### Step 1: one pod that does not fight Linux

A Java thread is a Linux task, so the pod's limits on tasks decide how many threads the JVM can start, and they fail late: the error shows up as `OutOfMemoryError: unable to create native thread` under load, not at startup. Before tuning anything in Java, check:

- **Task limits.** The container's pid limit (`pids.max` in its cgroup, set by the kubelet's pod pid limit) and the user's `nproc` limit. Every thread, in every pool, counts.
- **File descriptors.** `ulimit -n` covers every socket. A pod with thousands of client connections needs it raised.
- **Accept backlog.** `net.core.somaxconn` caps the queue of connections waiting to be accepted; the pre-bid service's listen backlog should not exceed it.
- **Ephemeral ports.** Many outbound connections to few hosts can exhaust `ip_local_port_range`. Fewer, multiplexed connections fix this better than a wider range.

Then make the JVM see the box it is really in:

- **CPU count.** The JVM sizes its default pools from the CPUs it detects in the container, and Netty, Finagle and the garbage collector size theirs from that. Pin it with `-XX:ActiveProcessorCount` to the pod's CPU request, and set GC thread counts explicitly, so every pool size is a decision rather than an accident.
- **CPU throttling.** With a CPU limit, a pod with more runnable threads than cores burns its quota early in each period and then sits throttled. That shows up as p99 spikes and lag, not as high average CPU. Keep runnable threads near the core count, which the partition-per-thread design already does.
- **Allocation.** At this rate garbage collection is a function of bytes allocated per event. Reuse buffers, keep counts in primitive arrays, avoid boxing, and measure allocation per event before choosing a collector.

### Step 2: threads in each pod

Thread count matters less than runnable threads per core. A filter pod with 8 vCPUs would run about 40 threads, and about 8 of them busy at peak:

| Pool | Threads | Busy at peak |
| --- | --- | --- |
| Filter workers, one Kafka consumer each | 6 | Yes |
| Kafka producers (shared, thread-safe), one sender thread each | 2 | Yes |
| Flags topic consumer | 1 | Lightly |
| Finagle Netty workers (admin, metrics, rule pushes) | 2 | No |
| Finagle timer | 1 | No |
| GC threads, set explicitly | 8 parallel, 2 concurrent | During collections |
| JIT compiler and other JVM threads | about 15 | No |

Six workers, not eight, leaves room for the producers' compression and the collector. A pre-bid pod with 4 vCPUs runs 4 Netty workers that do the lookups themselves, one flags consumer, the timer and the JVM's own threads: about 25 in all.

### Step 3: how many pods

The number that decides everything is CPU time per event. Measure it on one pod with production-shaped traffic, then:

> pods = events per second × CPU seconds per event ÷ target utilisation ÷ cores per pod

Worked example, with assumed costs to replace by measurement:

| Tier | Load | CPU per unit (assumption) | Cores at 100% | At 50% target | Pods |
| --- | --- | --- | --- | --- | --- |
| Filter | 600K events/s | 100 µs: decode, rules, encode, Kafka client | 60 | 120 | 15 × 8 vCPU, 8 GiB |
| Counter | 1.2M increments/s (2.4M before combining) | 20 µs: decode, update, changelog write | 24 | 48 | 12 × 4 vCPU, 12 GiB |
| Pre-bid | 200K checks/s (assumption) | 50 µs: Thrift and a lookup | 10 | 20 | 6 × 4 vCPU, 4 GiB, one more than CPU needs for zone spread |

That is 33 pods and about 190 vCPUs, plus the Kafka cluster, sized on its own. The 50% target is the headroom: half the CPU is for an attack that doubles traffic, or for draining a backlog at the same rate it built up.

Filter memory is mostly the flag set and Kafka buffers. At 10 million flagged keys in a primitive map at about 40 bytes each, the flag set is 400 MB, so a 5 GB heap in an 8 GiB pod leaves room for direct buffers, thread stacks and metaspace. Counter memory comes from the formula in section 4.

### Step 4: partitions, the one thing sized up front

Adding pods is cheap. Adding partitions to the increments topic is not: it changes which partition owns a key, so counter state moves. That is the one place I'd over-provision on day one.

- Events topic: at least as many partitions as filter threads at the largest expected scale. 15 pods × 6 workers is 90 threads; 192 partitions leaves room to double.
- Increments topic: 256 partitions, so counter tasks can spread over many more threads than the 12 pods start with.

### Step 5: multiply

| Trigger | Next step | What it costs |
| --- | --- | --- |
| Consumer lag grows at peak on every filter pod | Add filter pods, up to one thread per partition | More pods; nothing else changes |
| Filter threads equal partitions and lag still grows | Add partitions to the events topic | A rebalance; no state moves, because the filter keeps none per key |
| Lag on one increments partition, one key dominating | Salt that key | A sum at read time, more increments |
| Counter memory near the pod limit | More counter pods, or a count-min sketch in front of the full rings | Counts become approximate for the long tail |
| Flag set near the per-pod cap | Bloom filter in process, flagged keys in a remote store | A network hop for the flagged share |
| Pre-bid p99 near its deadline | Enable the concurrency limit, add replicas | More pods; rejected checks fail open |

## 12. Checking that it works

Proposal.

- **Load.** Replay a peak hour at 1x and 2x rate against a staging copy; label latency p99 and consumer lag are the pass criteria. Measure CPU and allocation per event on the way, and put the real numbers into section 11.
- **Catch-up.** Stop the counters for five minutes during a replay, restart them, and check that no new flags appear that a run without the stop did not produce.
- **Concurrency.** A test that asserts no counter or rule state is reachable from more than one thread, plus a stress test of a rule swap during full load.
- **Correctness.** A fixed corpus of labelled events, including known attack shapes, must produce the same labels on every rule set version that claims not to change them.
- **Failure drills.** Kill a counter pod during an attack replay and measure how long flags lag with and without a standby. Do a rolling restart at peak and check partitions do not move. Feed a poison event and check it lands in the dead-letter topic.
- **Linux limits.** Start the pod with a low pid limit and confirm it fails at startup with a clear error, not under load.

## 13. Limits of this design

- Flags lag the breach by a second or two, so the first events of an attack are labelled valid.
- Replays double-count a few increments; exact counts would need transactional writes.
- Threshold rules catch volume, not a careful adversary spread thin across many keys. That is a modelling problem this design does not solve.
- Every per-event cost, key count and pod count above is an assumption until one pod is measured.

## Open questions

- Did events reach the filter through a stream consumer, as drafted, or through a Finatra endpoint taking event batches over Thrift or HTTP? The answer decides whether Finagle's Netty threads sit on the 600K hot path.
- Owner point 4: which Linux and JVM settings actually needed changing to "enable threads"? The draft lists the usual suspects (pid limits, `nproc`, file descriptors, CPU count) as proposals.
- Did the filter call the counting service synchronously, or did counts flow asynchronously as drafted? Section 6 compares both.
- Replace or confirm the targets in section 2, and the per-event costs, key counts and pre-bid rate in sections 4 and 11.
- What was the longest rule window? The memory formula and the replay drop rule both depend on it.
- Must counts be exact, or is a small overcount on replay acceptable?
- Should the pre-bid check be in this post, or its own post?
- Sections 1, 7 and 8 are thin for a 45 minute walk. Merge them into Requirements and Workflows, as in other system design posts?

## What to do on Monday

1. Read your service's pid limit, `nproc`, `ulimit -n` and the CPU count the JVM reports, inside the container, and write them down next to every thread pool size you configure.
2. Measure CPU time and bytes allocated per event on one pod. Every capacity number you will ever give follows from those two.
3. Find any blocking call reachable from a Future callback or `Service.apply`, and move it to a bounded `FuturePool`. Then set a total timeout on every Finagle client that has none.

## Related

TODO: Link the matching doc or post.

## Sources

- Finagle, Threading Model: https://twitter.github.io/finagle/guide/ThreadingModel.html
- Finagle, Flags: https://twitter.github.io/finagle/guide/Flags.html
- Finagle, Clients (timeouts, retry budgets, load balancers): https://twitter.github.io/finagle/guide/Clients.html
- Finagle, Servers (concurrency limit, rejection): https://twitter.github.io/finagle/guide/Servers.html
- Finagle, MethodBuilder (backup requests): https://twitter.github.io/finagle/guide/MethodBuilder.html
- Finatra user guide: https://twitter.github.io/finatra/user-guide/
- Kafka, consumer configs (`group.instance.id`, `partition.assignment.strategy`, `max.poll.interval.ms`): https://kafka.apache.org/44/configuration/consumer-configs/
- Kafka, topic configs (`cleanup.policy`, `message.timestamp.type`): https://kafka.apache.org/44/configuration/topic-configs/
- Kafka, design (log compaction, static membership): https://kafka.apache.org/44/design/design/
- Kafka Streams, architecture (state stores, changelogs, standby replicas): https://kafka.apache.org/44/streams/architecture/
- Kafka Streams, configuration (`num.standby.replicas`): https://kafka.apache.org/44/streams/developer-guide/config-streams/
- Kubernetes, Process ID limits and reservations: https://kubernetes.io/docs/concepts/policy/pid-limiting/
