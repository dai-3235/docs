import java.util.concurrent.atomic.AtomicLongArray;
import java.util.concurrent.atomic.LongAdder;

final class LatencyHistogram {
    private static final long BUCKET_NANOS = 10_000;
    private static final int BUCKETS = 20_000;

    private final AtomicLongArray counts = new AtomicLongArray(BUCKETS + 1);
    private final LongAdder total = new LongAdder();

    void record(long nanos) {
        int bucket = (int) Math.min(BUCKETS, Math.max(0, nanos / BUCKET_NANOS));
        counts.incrementAndGet(bucket);
        total.increment();
    }

    long count() {
        return total.sum();
    }

    double percentileMillis(double percentile) {
        long n = total.sum();
        if (n == 0) {
            return 0;
        }
        long rank = (long) Math.ceil(percentile / 100.0 * n);
        long seen = 0;
        for (int b = 0; b <= BUCKETS; b++) {
            seen += counts.get(b);
            if (seen >= rank) {
                return b == BUCKETS ? Double.POSITIVE_INFINITY : (b + 1) * BUCKET_NANOS / 1_000_000.0;
            }
        }
        return Double.POSITIVE_INFINITY;
    }
}
