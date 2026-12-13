import java.util.concurrent.CompletableFuture;

final class UnsafeSharedCounting implements CountingService {
    private final ShortWindowStore store;

    UnsafeSharedCounting(int expectedKeys) {
        store = new ShortWindowStore(expectedKeys);
    }

    @Override
    public String name() {
        return "shared store, no locks (wrong on purpose)";
    }

    @Override
    public CompletableFuture<int[]> incrementAndGet(long[] keys, int size, long second) {
        int[] out = new int[size];
        for (int i = 0; i < size; i++) {
            out[i] = store.addAndCountLastMinute(keys[i], second, 1);
        }
        return CompletableFuture.completedFuture(out);
    }
}
