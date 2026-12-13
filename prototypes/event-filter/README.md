# PROTOTYPE: event filter threading and counting (throwaway)

Throwaway code that checks the assumptions in the system design post "Design a real-time event filter at 600K events per second" (daizhixia3235/docs#66). It lives on the `prototype/event-filter` branch and is never merged.

## Run

```sh
./run.sh            # everything, about 3 minutes
./run.sh check      # correctness only
./run.sh micro      # cost per event, per increment, memory per key
./run.sh counting   # single-writer shards against lock stripes
./run.sh pod        # one pod, offered load stepped up
```

It needs JDK 22 or later (multi-file source launch) and nothing else. The JVM flags in `run.sh` are the ones the post recommends: fixed, pre-touched heap and ZGC.

## What it models

The design's threading, on the JDK alone:

- 2 "io" threads stand in for Finagle's Netty workers and send batches of 100 events at a fixed offered rate.
- A 6-thread evaluation pool with a bounded queue runs decode, stateless rules, flag lookups and the long-window combiner, then hops back to the pool after the count call.
- An in-process counting service with 3 shard threads, each the only writer of its keys, holds 60 one-second and 10 one-minute buckets per key.
- The trap mode runs evaluation on the io thread and lets the count continuation run on the shard thread.

What it does not model: the network, Thrift encoding, Finagle itself, Kafka, the long-window tier, a real rule language, or the bucket promotion for long-tail keys. Measure those on a real pod.

## What one run on a 10-core laptop showed (JDK 27, ZGC, 4 GB heap)

| Check | Result |
| --- | --- |
| Window counter against a slow reference, 8,000 queries with late events | 0 mismatches |
| Lost updates, 8 threads hammering 10 hot keys | single-writer shards: 0; lock stripes: 0; shared store without locks: about 320,000 |
| Decode, 50 stateless rules, 3 flag lookups, 4-key combine | 0.14 µs CPU and 72 bytes per event, one thread |
| Short-window increment, 2M keys | 232 ns CPU per increment |
| Short-window memory | 624 bytes per key with the map at most half full |
| Counting, 6 callers, even keys | single-writer 12.6M increments/s, p99 0.19 ms; lock stripes 9.7M/s, p99 0.21 ms |
| Counting, 90% hot keys | single-writer 30.9M/s, p99 0.09 ms; lock stripes 20.1M/s, p99 0.15 ms |
| One pod, 5,000 rules, 400K events/s offered | all done, p99 0.75 ms, about 5 µs process CPU per event including the load generator |
| Trap, 5,000 rules, 200K events/s, evaluation on the io thread | p99 15.5 ms, against 0.75 ms for the design at twice the load |
| Store resize during a run | every p99 spike (133 to 153 ms) happened in a run where the store resized; no run without a resize spiked |

## What it means for the design

1. **The 100 µs per event assumption is far too high for the rule work itself.** Evaluation with 5,000 rules costs single-digit microseconds. The real cost per event will be decode, the network and Finagle, which this prototype does not have. Measure on a real pod before sizing; the pod count in the post is likely several times too high.
2. **Single-writer shards beat lock stripes, by more under hot keys** (1.3x even, 1.5x hot), and both are correct. The unlocked shared store loses updates, as expected.
3. **The trap is real once evaluation is heavy.** With cheap rules it does not show; with heavy rules, evaluation on the io thread multiplies p99 by about 20.
4. **A growing hash table is a latency bomb on a shard thread.** Doubling a table of 70-int bucket rings copies hundreds of MB on the one thread that owns those keys, and every call to that shard waits. The counting service must be pre-sized for the active keys in its longest window and must evict idle keys (for example by keeping two generations and dropping the older one every 10 minutes), never grow under load.
5. **Memory per key is about 2x the post's estimate** when bucket space is reserved for empty slots. Store buckets only for occupied keys, or budget for it.
6. **Low load looked slower than high load** (p50 4.6 ms at 25K, 0.7 ms at 400K). On a laptop with efficiency cores, idle threads wake slowly. On a pod with dedicated cores this should disappear; check it there.

Every number above is from one run on one laptop. Run it three times before trusting a single figure.
