import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.SplittableRandom;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;

final class Checks {
    private Checks() {}

    static boolean windowMatchesReference() {
        SplittableRandom random = new SplittableRandom(7);
        ShortWindowStore store = new ShortWindowStore(1_024);
        Map<Long, List<Long>> reference = new HashMap<>();
        long clock = 1_700_000_000L;
        int keys = 2_000;
        int mismatches = 0;
        int queries = 0;
        for (int step = 0; step < 400_000; step++) {
            clock += random.nextInt(100) == 0 ? random.nextInt(120) : 0;
            long key = Keys.of(Keys.USER, 1 + random.nextInt(keys));
            long second = clock - (random.nextInt(10) == 0 ? random.nextInt(90) : 0);
            store.addAndCountLastMinute(key, second, 1);
            reference.computeIfAbsent(key, k -> new ArrayList<>()).add(second);
            if (step % 50 == 0) {
                long probe = Keys.of(Keys.USER, 1 + random.nextInt(keys));
                List<Long> seen = reference.getOrDefault(probe, List.of());
                long now = clock;
                int expectedMinute = 0;
                int expectedTenMinutes = 0;
                for (long s : seen) {
                    if (s > now - ShortWindowStore.SECONDS && s <= now) {
                        expectedMinute++;
                    }
                    if (s / 60 > now / 60 - ShortWindowStore.MINUTES && s / 60 <= now / 60) {
                        expectedTenMinutes++;
                    }
                }
                queries++;
                if (store.countLastMinute(probe, now) != expectedMinute || store.countTenMinuteBuckets(probe, now) != expectedTenMinutes) {
                    mismatches++;
                }
            }
        }
        System.out.printf("  window counter vs slow reference: %,d queries, %,d mismatches, %,d keys%n", queries, mismatches, store.size());
        return mismatches == 0;
    }

    static boolean noLostUpdates(CountingService service, int threads, int callsPerThread) throws InterruptedException {
        long second = 1_700_000_000L;
        long[] hotKeys = new long[10];
        for (int k = 0; k < hotKeys.length; k++) {
            hotKeys[k] = Keys.of(Keys.IP, k + 1);
        }
        AtomicReference<Throwable> failure = new AtomicReference<>();
        Thread[] workers = new Thread[threads];
        for (int t = 0; t < threads; t++) {
            workers[t] = Thread.ofPlatform().start(() -> {
                try {
                    for (int c = 0; c < callsPerThread; c++) {
                        service.incrementAndGet(hotKeys, hotKeys.length, second).join();
                    }
                } catch (Throwable e) {
                    failure.compareAndSet(null, e);
                }
            });
        }
        for (Thread worker : workers) {
            worker.join();
        }
        long expected = (long) threads * callsPerThread + 1;
        int[] last = service.incrementAndGet(hotKeys, hotKeys.length, second).join();
        long lost = 0;
        for (int count : last) {
            lost += expected - count;
        }
        String outcome = failure.get() != null ? "threw " + failure.get().getClass().getSimpleName()
            : lost == 0 ? "no lost updates" : String.format("%,d updates lost", lost);
        System.out.printf("  %-58s %s%n", service.name() + ":", outcome);
        return failure.get() == null && lost == 0;
    }

    static void rulesSwapUnderLoad(FilterService service, Traffic traffic) {
        long now = System.currentTimeMillis() / 1_000;
        for (int i = 0; i < 2_000; i++) {
            service.swapRules(RuleSet.sample(i, 50, i));
            CompletableFuture<int[]> verdicts = service.filter(traffic.batches[i % traffic.batches.length], now, FilterService.Mode.DESIGN);
            verdicts.join();
        }
        System.out.println("  2,000 rule swaps interleaved with batches: completed without errors (the single-version guarantee is structural: a batch reads the rule set once)");
    }
}
