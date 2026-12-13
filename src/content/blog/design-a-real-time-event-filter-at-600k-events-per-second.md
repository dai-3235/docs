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
| Throughput | 600K events per second at peak (target), with 2x headroom | A filter that falls behind turns real-time labels into a backlog |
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
  E["Ad events<br/>event stream"] --> F["Filter workers<br/>rules, labels"]
  F --> L["Labelled events<br/>event stream"]
  F --> I["Count increments<br/>keyed by dimension"]
  I --> C["Counter workers<br/>sliding windows"]
  C --> G["Flags<br/>stream + key-value store"]
  G --> F
  G --> P["Pre-bid check<br/>Finatra Thrift"]
  AS["Ad server"] --> P
  R["Rules API<br/>Finatra HTTP"] --> F
```

**Draft**

Proposal. The one idea to say out loud: **every piece of mutable state has exactly one thread that writes it.** That is what lets this run at 600K events per second without a lock on the hot path.

- **Filter workers** consume the event stream, apply the stateless rules (bad IP ranges, malformed events, known bot user agents), look up flags, and emit the labelled event. They also emit one count increment per dimension.
- **Counter workers** own a slice of keys each. They keep the sliding windows in memory and publish a flag when a threshold is crossed. Splitting them from the filter is what lets one event be counted on four dimensions without four network calls.
- **Flags** go out as a compacted stream that every filter and pre-bid instance holds in memory, with a key-value store behind it for cold starts.
- **Pre-bid check** is a small Finatra Thrift service that answers from that in-memory flag set. It does no counting of its own.
- **Rules API** is a Finatra HTTP service that validates and versions rule sets and publishes them.

## 4. Data model and stores

**Owner points**

- TODO: The main things to remember and how long to keep them.

**Draft**

Proposal.

| Record | Key fields | Where it lives | Why |
| --- | --- | --- | --- |
| Ad event | event id, time, user, IP, device, ad, type | Event stream, kept a few days | Replay after a bad rule or a crash |
| Labelled event | event id, label, rule id, rule set version | Event stream | Billing reads it; the version makes a label explainable later |
| Count increment | dimension, key, window bucket, delta | Event stream, retention at least the longest rule window | Moves counting to the worker that owns the key |
| Window counts | dimension, key, ring of per-second buckets | Counter worker memory only | Rebuilt from the increment stream on restart |
| Flag | dimension, key, rule id, expires at | Compacted stream and key-value store | Every reader holds the whole set in memory |
| Rule set | version, compiled rules | Key-value store, pushed on change | One version is live everywhere at a time |

Counts are deliberately memory only. They are short-lived and rebuildable by replaying one longest window of increments, so a database for them would add a network hop per event and buy nothing.

## 5. The core flow, from start to finish

**Owner points**

- TODO: The one journey that matters most.

```mermaid
sequenceDiagram
  participant S as Event stream
  participant F as Filter worker
  participant C as Counter worker
  participant G as Flags
  S->>F: Batch of events (one partition)
  F->>F: Stateless rules, flag lookup in memory
  F->>S: Labelled events
  F->>S: Count increments, combined per key
  F->>S: Commit offsets after both writes succeed
  S->>C: Increments for keys this worker owns
  C->>C: Add to window, check thresholds
  C->>G: Flag key (until expiry)
  G-->>F: Flag arrives in memory
```

**Draft**

Proposal. A filter worker pulls a batch from one partition, labels it, writes the labels and the combined increments, and only then commits the offsets.

The order matters. Committing after the writes gives at-least-once: a crash between write and commit replays the batch, so some events get labelled twice and some increments get counted twice. Labels are keyed by event id, so a duplicate label is harmless downstream. A double-counted increment can push a key over a threshold slightly early. I accept that, because thresholds are heuristics with margin, and exactly-once counting would cost a transactional write on every batch at 600K events per second. If the owner's rules need exact counts, this is the decision to revisit.

A flag reaches the filter a second or two after the breach. Events in that gap are labelled valid. That lag is the price of keeping counting off the filter's hot path, and the stateless rules still catch the cheap cases at once.

On a slow downstream, the event stream is pull-based, so a worker that cannot write simply stops pulling. Backpressure is free as long as nothing in the worker buffers without a bound.

## 6. The algorithms, step by step

**Owner points**

- how to design for the java threading, concurency ...
- TODO: The hard problems.

**Draft**

Proposal. Three hard problems: threading on the JVM, counting on many dimensions without locks, and changing rules under load.

### Threading: decide who owns every thread

Finagle runs one fixed pool of Netty I/O threads shared by every client and server in the process, and it runs your code on them: `Service.apply` and every Future callback. Block one of those threads on JDBC, a file or a long computation and every connection pinned to it stalls, because a connection never moves to another I/O thread. Finatra is built on Finagle, so the same rule holds for a Finatra controller.

So I give every kind of work its own pool and size each pool for what it does:

| Work | Runs on | Size |
| --- | --- | --- |
| Network reads and writes | Finagle Netty workers | Set explicitly with `com.twitter.finagle.netty4.numWorkers` |
| Rule evaluation and counting (CPU) | One thread per owned partition | No more than the cores the pod is given |
| Blocking calls (key-value store warm-up, files) | A bounded `FuturePool` | Little's law: calls per second times seconds each call blocks |
| Timers | Finagle's timer | Keep timer work tiny; it is shared |

Set the Netty worker count explicitly. The Finagle docs give two different defaults on two pages, and in a container the number of CPUs the JVM sees decides it either way. Finagle also has an experimental offload filter, `com.twitter.finagle.offload.numWorkers`, which moves all application work off the I/O threads. It is a reasonable safety net for the pre-bid service, but it is not a reason to block, and the docs still say blocking work belongs in a `FuturePool`.

The partition-per-thread rule is the real concurrency design. A partition is consumed by one thread, its keys' state is touched only by that thread, and so no counter needs a lock, an atomic or a concurrent map. Adding throughput means adding partitions and threads, not tuning lock contention.

### Counting on many dimensions without shared state

A single event must count against its user, its IP, its device and its ad. Those keys hash to different partitions, so no one thread can own all four.

The filter emits one increment per dimension, keyed by `(dimension, key)`, and a counter worker that owns that key's partition applies it. Before emitting, the filter combines increments for the same key within a batch. That one step matters most under attack, because attack traffic is exactly the traffic that repeats keys: a carrier NAT IP or a scripted account produces thousands of events per second on one key, and combining turns them into one increment per batch.

Each key holds a ring of per-second buckets covering the longest window any rule uses. Adding is one array write; reading a window is a sum over the ring. Keys with no events for a full window are dropped, which bounds memory by active keys, not all keys ever seen.

When a combined key still runs hot enough to saturate one counter thread, split it by salting the key into a few sub-keys and summing them at read time. I'd add that only when a measured hot key appears, not upfront.

### Changing rules under load

Rules arrive as text in a small expression language. The rules API parses and type-checks them, compiles them into an immutable rule set with the cheapest checks first, and publishes it with a version.

Each worker holds the live rule set behind one volatile reference. A reload builds the new set off to the side and swaps the reference. Evaluating threads read the reference once per batch, so a batch is evaluated against one version from start to finish and no reader ever takes a lock. The version is written into every label, so a disputed label can be traced to the exact rules that produced it.

## 7. Read and query paths

**Owner points**

- TODO: What people look up or watch.

**Draft**

Proposal.

### Pre-bid check

The ad server asks whether a user, IP or device is flagged. The pre-bid service answers from its in-memory copy of the flag stream, so a check is a hash lookup and the answer is at most a couple of seconds stale.

If the check misses its deadline, the ad server serves the ad anyway. Fail open is the right default here: blocking real users costs revenue on every request, and the post-hoc filter will still catch the event for billing.

### Analyst lookups

An analyst asks why a key was flagged. The flag carries the rule id, and the counter worker can answer a debug read of a key's current windows. Anything older comes from the labelled event stream.

## 8. Security, abuse and privacy

**Owner points**

- TODO: Who might cheat or misuse it, and what data is sensitive.

**Draft**

Proposal.

| Risk | What the design does | What stays unsolved |
| --- | --- | --- |
| Attackers probe the thresholds | Rules and thresholds are never exposed; flags expire rather than being lifted on demand | A patient attacker staying just under every threshold |
| A bad rule labels everything invalid | Rules are versioned; a new version is compared against the old one on live traffic before it goes live | Subtle rules that are only wrong for one segment |
| IPs and device ids are personal data | Counts and flags expire on a short window; nothing keyed by them is kept long term | Retention of the raw event stream follows the platform's policy |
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
| `POST /rules/{version}/activate` | Analyst to rules API | version | active version | Yes |
| `GET /counts/{dimension}/{key}` | Analyst to counter | key | current windows and flags | Yes |

`checkRequest` is the only call on a live request path, so it is the only one that needs a deadline and admission control (section 11).

## 10. Technology choices

**Owner points**

- also with finagle, Finatra

**Draft**

Proposal.

| Need | Choice | Alternative | Why |
| --- | --- | --- | --- |
| RPC servers and clients | Finagle | gRPC on Netty directly | Per-client timeouts, retry budgets, backup requests and load balancing come built in |
| Service framework | Finatra (HTTP and Thrift) | Plain TwitterServer | Routing, validation and dependency injection on top of Finagle, with Finagle's threading model unchanged |
| Event transport | A partitioned log (Kafka) | A queue | Replay, per-partition ordering and pull-based backpressure |
| Window counts | Worker memory | A shared cache | No network hop per event; rebuildable from the log |
| Flags and rule sets | Compacted log plus a key-value store | A database read per check | Every reader holds the whole set locally |

Finagle defaults that matter here, all from its docs:

- A client's request timeout is unbounded by default. Set `withTimeoutTotal` on every client the filter or the pre-bid service uses.
- Retries draw from a budget of about 20% of requests plus 10 retries per second, which stops a slow dependency from turning into a retry storm. Keep it.
- Clients use power of two choices with least loaded by default, which is the right default for many small, uniform requests.
- A server's concurrency limit is off by default. Turn it on for the pre-bid service so overload is rejected quickly, not queued past the ad server's deadline.
- Backup requests (`idempotent(maxExtraLoad)` on `MethodBuilder`) send a second copy once a request is slower than a chosen percentile. Use them for key-value store reads at cold start, never for anything that writes.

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

- **CPU count.** The JVM sizes its default pools from the CPUs it detects in the container, and Netty and Finagle size theirs from that. Pin it with `-XX:ActiveProcessorCount` to the pod's CPU request, so every pool size is a decision rather than an accident.
- **CPU throttling.** With a CPU limit, a pod with more runnable threads than cores burns its quota early in each period and then sits throttled. That shows up as p99 spikes, not as high average CPU. Keep runnable threads near the core count, which the partition-per-thread design already does.
- **Allocation.** At this rate garbage collection is a function of bytes allocated per event. Reuse buffers, avoid boxing in the counter ring, and measure allocation per event before choosing a collector.

### Step 2: measure the ceiling

Run one pod against replayed production-shaped traffic and raise the rate until label latency or consumer lag breaks the target. Assumption for planning: one 8-core pod sustains about 20,000 events per second, so 600K needs about 30 pods and 2x headroom means about 60. Replace this number with the measured one before sizing anything.

### Step 3: multiply

| Trigger | Next step | What it costs |
| --- | --- | --- |
| Consumer lag grows at peak on every pod | Add filter pods, up to one thread per partition | More pods; nothing else changes |
| Pods equal partitions and lag still grows | Add partitions to the event stream | A rebalance; counter state for moved keys is rebuilt from the log |
| One counter thread saturates on a hot key | Salt that key into sub-keys | A sum at read time, more increments |
| Counter memory near the pod limit | Shorter longest window, or a count-min sketch for the long window | Counts become approximate on that window |
| Pre-bid p99 near its deadline | Enable offload and the concurrency limit; add replicas | More pods; rejected checks fail open |

## 12. Checking that it works

Proposal.

- **Load.** Replay a peak hour at 1x and 2x rate against a staging copy; label latency p99 and consumer lag are the pass criteria.
- **Concurrency.** A test that asserts no counter or rule state is reachable from more than one thread, plus a stress test of a rule swap during full load.
- **Correctness.** A fixed corpus of labelled events, including known attack shapes, must produce the same labels on every rule set version that claims not to change them.
- **Failure drills.** Kill a counter worker during an attack replay and measure how long flags lag; make the key-value store slow and check the pre-bid service fails open inside its deadline.
- **Linux limits.** Start the pod with a low pid limit and confirm it fails at startup with a clear error, not under load.

## 13. Limits of this design

- Flags lag the breach by a second or two, so the first events of an attack are labelled valid.
- Replays double-count a few increments; exact counts would need transactional writes.
- Threshold rules catch volume, not a careful adversary spread thin across many keys. That is a modelling problem this design does not solve.
- The 20K events per second per pod figure is an assumption until a pod is measured.

## Open questions

- Did events reach the filter through a stream consumer, as drafted, or through a Finatra endpoint taking event batches over Thrift or HTTP? The answer decides whether Finagle's Netty threads sit on the 600K hot path.
- Owner point 4: which Linux and JVM settings actually needed changing to "enable threads"? The draft lists the usual suspects (pid limits, `nproc`, file descriptors, CPU count) as proposals.
- Did the filter call the counting service synchronously, or did counts flow asynchronously as drafted?
- Replace or confirm the targets in section 2 and the 20K events per second per pod assumption.
- Must counts be exact, or is a small overcount on replay acceptable?
- Should the pre-bid check be in this post, or its own post?
- Sections 1, 7 and 8 are thin for a 45 minute walk. Merge them into Requirements and Workflows, as in other system design posts?

## What to do on Monday

1. Read your service's pid limit, `nproc`, `ulimit -n` and the CPU count the JVM reports, inside the container, and write them down next to every thread pool size you configure.
2. List every Finagle client and set a total timeout on each one that has none.
3. Find any blocking call reachable from a Future callback or `Service.apply`, and move it to a bounded `FuturePool`.

## Related

TODO: Link the matching doc or post.

## Sources

- Finagle, Threading Model: https://twitter.github.io/finagle/guide/ThreadingModel.html
- Finagle, Flags: https://twitter.github.io/finagle/guide/Flags.html
- Finagle, Clients (timeouts, retry budgets, load balancers): https://twitter.github.io/finagle/guide/Clients.html
- Finagle, Servers (concurrency limit, rejection): https://twitter.github.io/finagle/guide/Servers.html
- Finagle, MethodBuilder (backup requests): https://twitter.github.io/finagle/guide/MethodBuilder.html
- Finatra user guide: https://twitter.github.io/finatra/user-guide/
- Kubernetes, Process ID limits and reservations: https://kubernetes.io/docs/concepts/policy/pid-limiting/
