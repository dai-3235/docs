import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.LongAdder;
import java.util.concurrent.locks.LockSupport;

final class PodSim {
    record Result(String label, double offered, double achieved, double p50, double p99, double p999, long rejectedBatches, long storeResizes, double cpuMicrosPerEvent, double bytesPerEvent, double invalidShare) {}

    private PodSim() {}

    static Result run(String label, FilterService service, FilterService.Mode mode, Traffic traffic, int ioThreads, double eventsPerSecond, int seconds) throws InterruptedException {
        LatencyHistogram latency = new LatencyHistogram();
        LongAdder completedEvents = new LongAdder();
        LongAdder invalidEvents = new LongAdder();
        LongAdder rejected = new LongAdder();
        LongAdder outstanding = new LongAdder();
        LongAdder ioThreadBytes = new LongAdder();
        long epochSecondAtStart = System.currentTimeMillis() / 1_000;
        long start = System.nanoTime();
        long end = start + TimeUnit.SECONDS.toNanos(seconds);
        long intervalNanos = (long) (traffic.batchSize * 1e9 / (eventsPerSecond / ioThreads));
        Usage before = Usage.now();
        long resizesBefore = ShortWindowStore.RESIZES.sum();
        Thread[] io = new Thread[ioThreads];
        for (int t = 0; t < ioThreads; t++) {
            int offset = t;
            io[t] = Thread.ofPlatform().name("io-" + t).start(() -> {
                long intended = start + offset * intervalNanos / ioThreads;
                int index = offset;
                while (intended < end) {
                    long wait = intended - System.nanoTime();
                    if (wait > 50_000) {
                        LockSupport.parkNanos(wait - 20_000);
                        continue;
                    }
                    while (System.nanoTime() < intended) {
                        Thread.onSpinWait();
                    }
                    long scheduled = intended;
                    byte[] payload = traffic.batches[index % traffic.batches.length];
                    index += ioThreads;
                    long nowSecond = epochSecondAtStart + (System.nanoTime() - start) / 1_000_000_000L;
                    outstanding.increment();
                    try {
                        service.filter(payload, nowSecond, mode).whenComplete((verdicts, error) -> {
                            if (error == null) {
                                latency.record(System.nanoTime() - scheduled);
                                completedEvents.add(verdicts.length);
                                int invalid = 0;
                                for (int v : verdicts) {
                                    if (v != RuleSet.VALID) {
                                        invalid++;
                                    }
                                }
                                invalidEvents.add(invalid);
                            } else {
                                rejected.increment();
                            }
                            outstanding.decrement();
                        });
                    } catch (RejectedExecutionException e) {
                        rejected.increment();
                        outstanding.decrement();
                    }
                    intended += intervalNanos;
                }
                ioThreadBytes.add(Usage.currentThreadAllocatedBytes());
            });
        }
        for (Thread thread : io) {
            thread.join();
        }
        long drainUntil = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (outstanding.sum() > 0 && System.nanoTime() < drainUntil) {
            Thread.sleep(5);
        }
        double elapsedSeconds = (System.nanoTime() - start) / 1e9;
        Usage after = Usage.now();
        long events = Math.max(1, completedEvents.sum());
        return new Result(label, eventsPerSecond, completedEvents.sum() / elapsedSeconds,
            latency.percentileMillis(50), latency.percentileMillis(99), latency.percentileMillis(99.9),
            rejected.sum(),
            ShortWindowStore.RESIZES.sum() - resizesBefore,
            (after.processCpuNanos - before.processCpuNanos) / 1_000.0 / events,
            (double) (after.allocatedBytes - before.allocatedBytes + ioThreadBytes.sum()) / events,
            (double) invalidEvents.sum() / events);
    }
}
