import java.util.concurrent.CompletableFuture;
import java.util.concurrent.locks.ReentrantLock;

final class LockedCounting implements CountingService {
    private final ShortWindowStore[] stripes;
    private final ReentrantLock[] locks;

    LockedCounting(int stripeCount, int expectedKeysPerStripe) {
        stripes = new ShortWindowStore[stripeCount];
        locks = new ReentrantLock[stripeCount];
        for (int s = 0; s < stripeCount; s++) {
            stripes[s] = new ShortWindowStore(expectedKeysPerStripe);
            locks[s] = new ReentrantLock();
        }
    }

    @Override
    public String name() {
        return "shared store, " + stripes.length + " lock stripes, caller threads write";
    }

    @Override
    public CompletableFuture<int[]> incrementAndGet(long[] keys, int size, long second) {
        int[] out = new int[size];
        for (int i = 0; i < size; i++) {
            int s = Math.floorMod(Keys.spread(keys[i]), stripes.length);
            ReentrantLock lock = locks[s];
            lock.lock();
            try {
                out[i] = stripes[s].addAndCountLastMinute(keys[i], second, 1);
            } finally {
                lock.unlock();
            }
        }
        return CompletableFuture.completedFuture(out);
    }
}
