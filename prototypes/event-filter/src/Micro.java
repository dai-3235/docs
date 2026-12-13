import java.util.SplittableRandom;
import java.util.concurrent.TimeUnit;

final class Micro {
    private Micro() {}

    static void statelessPerEvent(FilterService service, Traffic traffic, int warmSeconds, int measureSeconds) {
        long now = System.currentTimeMillis() / 1_000;
        run(service, traffic, now, warmSeconds);
        long cpuBefore = Usage.currentThreadCpuNanos();
        long bytesBefore = Usage.currentThreadAllocatedBytes();
        long events = run(service, traffic, now, measureSeconds);
        double nanosPerEvent = (double) (Usage.currentThreadCpuNanos() - cpuBefore) / events;
        double bytesPerEvent = (double) (Usage.currentThreadAllocatedBytes() - bytesBefore) / events;
        System.out.printf("  decode + stateless rules + 3 flag lookups + 4-key combine: %.2f us CPU and %.0f bytes allocated per event, one thread%n", nanosPerEvent / 1_000, bytesPerEvent);
    }

    private static long run(FilterService service, Traffic traffic, long now, int seconds) {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
        long events = 0;
        int index = 0;
        while (System.nanoTime() < end) {
            FilterService.Stage stage = service.statelessStage(traffic.batches[index++ % traffic.batches.length], now);
            events += stage.size();
        }
        return events;
    }

    static void counterUpdate(int keys, int warmSeconds, int measureSeconds) {
        ShortWindowStore store = new ShortWindowStore(keys);
        SplittableRandom random = new SplittableRandom(11);
        long second = 1_700_000_000L;
        for (int k = 0; k < keys; k++) {
            store.addAndCountLastMinute(Keys.of(Keys.USER, k + 1), second, 1);
        }
        long[] probes = new long[1 << 20];
        for (int i = 0; i < probes.length; i++) {
            probes[i] = Keys.of(Keys.USER, 1 + random.nextInt(keys));
        }
        loop(store, probes, second, warmSeconds);
        long cpuBefore = Usage.currentThreadCpuNanos();
        long ops = loop(store, probes, second, measureSeconds);
        double nanos = (double) (Usage.currentThreadCpuNanos() - cpuBefore) / ops;
        System.out.printf("  short-window add and count, %,d keys: %.0f ns CPU per increment, one shard thread%n", keys, nanos);
    }

    private static long loop(ShortWindowStore store, long[] probes, long baseSecond, int seconds) {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
        long ops = 0;
        long sink = 0;
        while (System.nanoTime() < end) {
            long second = baseSecond + ops / 2_000_000;
            for (int i = 0; i < 4_096; i++) {
                sink += store.addAndCountLastMinute(probes[(int) ((ops + i) & (probes.length - 1))], second, 1);
            }
            ops += 4_096;
        }
        if (sink == 42) {
            System.out.print("");
        }
        return ops;
    }

    static void memoryPerKey(int keys) {
        long before = Usage.usedHeapBytes();
        ShortWindowStore store = new ShortWindowStore(keys);
        for (int k = 0; k < keys; k++) {
            store.addAndCountLastMinute(Keys.of(Keys.IP, k + 1), 1_700_000_000L, 1);
        }
        long after = Usage.usedHeapBytes();
        System.out.printf("  short-window state: %.0f bytes per key at %,d keys (every key a full ring, map at most half full)%n", (double) (after - before) / keys, store.size());
    }
}
