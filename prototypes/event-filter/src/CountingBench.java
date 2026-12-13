import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.LongAdder;

final class CountingBench {
    private CountingBench() {}

    static void run(CountingService service, Traffic traffic, String trafficLabel, int callers, int warmSeconds, int measureSeconds) throws InterruptedException {
        long[][] requests = new long[traffic.batches.length][];
        Batch batch = new Batch(traffic.batchSize);
        for (int b = 0; b < traffic.batches.length; b++) {
            batch.decode(traffic.batches[b]);
            long[] keys = new long[batch.size * 2];
            for (int i = 0; i < batch.size; i++) {
                keys[i * 2] = Keys.of(Keys.USER, batch.users[i]);
                keys[i * 2 + 1] = Keys.of(Keys.IP, batch.ips[i]);
            }
            requests[b] = keys;
        }
        LatencyHistogram latency = new LatencyHistogram();
        LongAdder increments = new LongAdder();
        AtomicBoolean measuring = new AtomicBoolean(false);
        AtomicBoolean running = new AtomicBoolean(true);
        Thread[] threads = new Thread[callers];
        for (int t = 0; t < callers; t++) {
            int offset = t;
            threads[t] = Thread.ofPlatform().start(() -> {
                int index = offset;
                while (running.get()) {
                    long[] keys = requests[index % requests.length];
                    index += callers;
                    long second = System.currentTimeMillis() / 1_000;
                    long started = System.nanoTime();
                    service.incrementAndGet(keys, keys.length, second).join();
                    if (measuring.get()) {
                        latency.record(System.nanoTime() - started);
                        increments.add(keys.length);
                    }
                }
            });
        }
        Thread.sleep(TimeUnit.SECONDS.toMillis(warmSeconds));
        measuring.set(true);
        long start = System.nanoTime();
        Thread.sleep(TimeUnit.SECONDS.toMillis(measureSeconds));
        measuring.set(false);
        double seconds = (System.nanoTime() - start) / 1e9;
        running.set(false);
        for (Thread thread : threads) {
            thread.join();
        }
        System.out.printf("  %-52s %-16s %,12.0f increments/s   call p50 %6.2f ms   p99 %6.2f ms%n",
            service.name(), trafficLabel, increments.sum() / seconds, latency.percentileMillis(50), latency.percentileMillis(99));
    }
}
