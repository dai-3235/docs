---
title: "Tuning one pod: Kubernetes, Linux threads, the JVM and Finagle"
description: "How to make one online filter pod run well on Kubernetes and the JVM, measure its ceiling, and only then work out how many pods 600K ad requests per second need."
draft: false
sidebar:
  label: Tuning one pod
  order: 4
---

The [online filter](../online-filter/) is CPU-bound and latency-bound at once. A default pod spec and a default JVM image are tuned for sharing a node politely, not for that. This page starts with a single pod: what Kubernetes, Linux, the JVM and Finagle's threads have to agree on before one instance runs well. Then it scales out only as far as the measurements say.

## Step 1: the pod spec

The settings that matter:

- **Guaranteed QoS with whole CPUs.** Set requests equal to limits for CPU and memory, with an integer CPU count. With the kubelet's `static` CPU manager policy, such a container gets exclusive cores, so it is never throttled by the CFS quota or descheduled for a neighbour. The default policy is `none`, so this is a node-level change to ask for.
- **Without exclusive cores, keep runnable threads at the core count.** Under a CPU limit, a pod with more busy threads than cores burns its quota early in each period and then sits throttled. That shows up as p99 spikes and timeouts with average CPU well under the limit.
- **Threads are Linux tasks.** This is what "enabling threads" comes down to. Each Java thread is a task the kernel schedules, and the pod's pid limit and the `nproc` limit cap how many the JVM can start. The failure, `OutOfMemoryError: unable to create native thread`, comes under load, not at startup. About 40 threads per pod is nowhere near a sensible limit; a thread-per-request design would be.
- **File descriptors.** Check `ulimit -n` inside the container. ThriftMux carries many requests over a few connections, which keeps this low.
- **Sysctls.** `net.ipv4.ip_local_port_range` is a safe sysctl a pod can set. `net.core.somaxconn` is not: the cluster admin must allow it per node with the kubelet's `--allowed-unsafe-sysctls`. With multiplexed connections, neither usually needs changing.
- **Readiness.** Ready only after the rules, lists and flags are loaded and the JIT is warm. A pod that answers from an empty flag set says "not flagged" to everything. Drain on shutdown with a grace period longer than the longest call.
- **Spread.** Topology spread across zones, and a disruption budget so a node drain never takes out a large share of the filter at once.

## Step 2: the image and the JVM

The JVM is container-aware by default on Linux: it reads the pod's CPU and memory limits. What it does with them is the problem.

- **Heap.** By default the maximum heap is 25% of the container's memory, a quarter of what you paid for. Set `-XX:MaxRAMPercentage` to about 60 to 70, leaving the rest for Netty's direct buffers, thread stacks, metaspace and the code cache.
- **Fixed heap.** Set the initial heap equal to the maximum and add `-XX:+AlwaysPreTouch`, so the heap is faulted in at startup, not during the first traffic peak.
- **CPU count.** Set `-XX:ActiveProcessorCount` to the pod's CPUs. It sizes GC and `ForkJoinPool` threads, and Netty and Finagle size their defaults from it. Then set every pool explicitly anyway.
- **Collector.** A low-pause collector on the filter pods: Generational ZGC (`-XX:+UseZGC`, plus `-XX:+ZGenerational` on JDK 21). It trades some CPU and heap headroom for pauses short enough to disappear inside a 40 ms budget.
- **Allocation.** At this rate GC cost is bytes allocated per event. Decode into reused buffers, keep counts in primitive arrays, avoid boxing in the flag and count maps, and measure allocation per event before tuning the collector.
- **Exit on OOM.** Let an out-of-memory error kill the process, so Kubernetes restarts a clean pod instead of leaving a half-alive one in the hash ring.
- **Native transport.** Finagle uses Linux's native epoll transport by default when it is available. Use a glibc-based image and check the startup log that it loaded.
- **Always-on profiling.** Keep a low-overhead flight recording and GC logs running, so the first production spike can be diagnosed without a redeploy.

## Step 3: threads in each pod

Thread count matters less than busy threads per core.

| Pod | Busy threads | Other threads | Total |
| --- | --- | --- | --- |
| Online filter, 8 vCPU | 6 evaluation, 2 Netty | background subscription, timer, GC, JIT | about 35 |
| Redis primary, 2 vCPU | 1 main thread that runs every command and script | 1 I/O thread (`io-threads 2`), background jobs | a handful |

Six evaluation threads on eight cores, not eight, leaves room for the Netty threads and the collector. A Redis shard's throughput is its one main thread, so more cores per Redis pod buy nothing past the I/O thread; more shards do.

## Step 4: how many pods

The number that decides everything is CPU time per unit of work. Measure it on one pod with production-shaped traffic, then:

> pods = load × CPU seconds per unit ÷ target utilisation ÷ cores per pod

Worked example, with assumed costs to replace by measurement:

| Tier | Load | CPU per unit (assumption) | Cores at 100% | At 50% | Pods |
| --- | --- | --- | --- | --- | --- |
| Online event filter | 600K events/s | 100 µs per event | 60 | 120 | 15 × 8 vCPU, 8 GiB |
| Redis Cluster | About 1M `countAndCheck` script calls/s (one per key per batch, pipelined in 24K round trips), plus 600K `checkCaps` script calls/s from ad servers | 10 µs of main-thread time per script call | 16 | 32 | 32 primaries and 32 replicas, each 2 vCPU and 4 GiB; the `checkCaps` calls are over a third of it |

That is 15 filter pods and 64 Redis pods, about 250 vCPUs for the online side, at 600K ad requests and about 600K events a second. The replicas are mostly idle: they apply the replication stream and serve hedged reads, and they are there to take over. The pre-bid filter's lookups run inside the ad servers, a few microseconds per request, and are sized with them. Note what the `checkCaps` calls do: one small script call per ad request, not per batch. Measure its main-thread cost with real keys first; pipelining the cap checks of concurrent requests to the same node is the next saving. Hedging `checkCaps` ([non-functional requirements](../non-functional/)) adds a few percent on top. The [post filter](../post-filter/) is sized on its own page.

The 100 µs per event is unverified in either direction. The prototype below showed that rule evaluation is not where the cost is: 5,000 rules took single-digit microseconds per event. It left out decode, the network, Thrift and Finagle, so only a real pod can say what an event costs end to end. If collectors sent single events instead of batches of about 100, the filter would serve 600K calls a second instead of 6K, and the per-call cost of Finagle and Thrift would add whole pods. Batching at the collector is the cheapest capacity in the design.

## Step 5: multiply

| Trigger | Next step | What it costs |
| --- | --- | --- |
| Filter evaluation queue rejecting at peak | Add filter pods | More pods; nothing else changes |
| Redis main thread above 50% at peak | Add shards and move slots to them | Live slot migration; keys move with their counts, nothing starts from zero |
| One Redis shard saturated by a key | Salt that key, or give its slot a shard of its own | A sum on read |
| Redis memory near its limit | Two counters per key for short windows, as Cloudflare does, then more shards | A small, measured counting error online |
| Redis p99 near the 5 ms timeout at planned load, or Redis the largest line in the CPU bill | Replace Redis with a purpose-built in-memory counting service: Finagle's partition-aware client, one writer thread per shard, primitive arrays. The prototype below tested exactly that design | About half the CPU; in exchange, a service to build, reshard and fail over yourself |
| Flag set near the per-pod cap | Bloom filter in process, flagged keys in a remote store | A network hop for the flagged share |

## What a prototype showed

A throwaway prototype of the filter's threading and of the purpose-built counting shards, the scale step after Redis, in plain Java with no dependencies, is on the [`prototype/event-filter`](https://github.com/dai-3235/docs/tree/prototype/event-filter/prototypes/event-filter) branch. It leaves out the network, Thrift, Finagle, Kafka and frequency caps, so it checks the concurrency design and the cost of the rule work, not the platform. One run on a 10-core laptop, plus a control run with the counting tables pre-sized:

| Question | Result | What it changes |
| --- | --- | --- |
| Does the bucket ring count correctly, with late events? | 0 mismatches against a slow reference over 8,000 queries | Nothing |
| Do single-writer shards lose updates? | None; a shared store without locks lost about 320,000 of 1.6 million | Nothing; the unlocked version shows why the rule exists |
| Single-writer shards against lock stripes | 12.6M against 9.7M increments a second with even keys; 30.9M against 20.1M with 90% hot keys | Confirms the choice, and the gap widens under attack |
| Cost of rule evaluation | 0.14 µs per event with 50 rules; single-digit µs with 5,000 | Rules are not the cost; the end-to-end cost per event is still unmeasured |
| Does evaluating on the I/O threads hurt? | With 5,000 rules at 200K events a second: evaluation on 2 I/O threads, p99 7.7 ms; the design's 2 I/O plus 6 evaluation threads, 2.2 ms; evaluation on 6 I/O threads, 1.85 ms | The harm is CPU work squeezed onto a small pool. Finagle's extra cost, a pinned connection on a busy I/O thread, is not modelled; that argument rests on Finagle's docs |
| What made p99 spike? | Every spike, 133 to 153 ms, came in a run where a counting table resized. Pre-sized, no resizes and no spike | If the purpose-built service is ever built: pre-size its tables and evict by generation |
| Memory per short-window key | 624 bytes, about twice the estimate | Budget twice the estimate |

Every figure is one run on one laptop, and the laptop's efficiency cores made low load look slower than high load. Run it three times, then run its load test against a real pod.

## Checking that it works

- **One pod.** Find its ceiling with production-shaped traffic: CPU and bytes allocated per event, p99 at 50% and 80% CPU, and throttled periods from the cgroup. Put the real numbers into step 4.
- **Load.** Replay a peak hour at 1x and 2x against a staging copy. Filter p99 and the share of partial verdicts are the pass criteria.
- **Concurrency.** A test that asserts no count or rule state is reachable from more than one writer thread, and a rule swap under full load.
- **Failure drills.** Kill a Redis primary during an attack replay and measure what passes. Do a rolling restart at peak.

## What to do on Monday

1. Inside a running pod, read the CPU count, maximum heap and pid limit the JVM actually sees. If the heap is a quarter of the pod's memory, that is the first fix.
2. Measure CPU time and bytes allocated per event on one pod. Every capacity number follows from those two.

## Sources

- Kubernetes, CPU management policies: https://kubernetes.io/docs/tasks/administer-cluster/cpu-management-policies/
- Kubernetes, Pod quality of service classes: https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/
- Kubernetes, Using sysctls in a cluster: https://kubernetes.io/docs/tasks/administer-cluster/sysctl-cluster/
- Kubernetes, Process ID limits and reservations: https://kubernetes.io/docs/concepts/policy/pid-limiting/
- Java 21, the `java` command (`MaxRAMPercentage`, `ActiveProcessorCount`, `AlwaysPreTouch`, container support): https://docs.oracle.com/en/java/javase/21/docs/specs/man/java.html
- Finagle, Flags (`netty4.numWorkers`, `netty4.useNativeEpoll`): https://twitter.github.io/finagle/guide/Flags.html
- Cloudflare, Counting things, a lot of different things: https://blog.cloudflare.com/counting-things-a-lot-of-different-things/
