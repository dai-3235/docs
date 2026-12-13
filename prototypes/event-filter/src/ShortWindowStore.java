import java.util.Arrays;
import java.util.concurrent.atomic.LongAdder;

final class ShortWindowStore {
    static final int SECONDS = 60;
    static final int MINUTES = 10;
    static final int BUCKETS = SECONDS + MINUTES;
    private static final long NEVER = Long.MIN_VALUE;
    static final LongAdder RESIZES = new LongAdder();

    private long[] keys;
    private long[] lastSecond;
    private int[] buckets;
    private int size;

    ShortWindowStore(int expectedKeys) {
        int capacity = Integer.highestOneBit(Math.max(16, expectedKeys * 2) - 1) << 1;
        keys = new long[capacity];
        lastSecond = new long[capacity];
        buckets = new int[capacity * BUCKETS];
    }

    int size() {
        return size;
    }

    int addAndCountLastMinute(long key, long second, int delta) {
        int slot = slotFor(key);
        advance(slot, second);
        long last = lastSecond[slot];
        int base = slot * BUCKETS;
        if (second > last - SECONDS) {
            buckets[base + (int) Math.floorMod(second, (long) SECONDS)] += delta;
        }
        if (second / SECONDS > last / SECONDS - MINUTES) {
            buckets[base + SECONDS + (int) Math.floorMod(second / SECONDS, (long) MINUTES)] += delta;
        }
        return sumSeconds(slot, last);
    }

    int countLastMinute(long key, long now) {
        int slot = find(key);
        return slot < 0 ? 0 : sumSeconds(slot, now);
    }

    int countTenMinuteBuckets(long key, long now) {
        int slot = find(key);
        if (slot < 0) {
            return 0;
        }
        long last = lastSecond[slot];
        long from = Math.max(now / SECONDS, last / SECONDS) - MINUTES + 1;
        long to = Math.min(now / SECONDS, last / SECONDS);
        int base = slot * BUCKETS + SECONDS;
        int total = 0;
        for (long m = from; m <= to; m++) {
            total += buckets[base + (int) Math.floorMod(m, (long) MINUTES)];
        }
        return total;
    }

    private int sumSeconds(int slot, long now) {
        long last = lastSecond[slot];
        long from = Math.max(now, last) - SECONDS + 1;
        long to = Math.min(now, last);
        int base = slot * BUCKETS;
        int total = 0;
        for (long s = from; s <= to; s++) {
            total += buckets[base + (int) Math.floorMod(s, (long) SECONDS)];
        }
        return total;
    }

    private void advance(int slot, long second) {
        long last = lastSecond[slot];
        if (second <= last) {
            return;
        }
        int base = slot * BUCKETS;
        if (last == NEVER || second - last >= (long) SECONDS * MINUTES) {
            Arrays.fill(buckets, base, base + BUCKETS, 0);
        } else {
            long secondSteps = Math.min(second - last, SECONDS);
            for (long s = second - secondSteps + 1; s <= second; s++) {
                buckets[base + (int) Math.floorMod(s, (long) SECONDS)] = 0;
            }
            long minuteSteps = Math.min(second / SECONDS - last / SECONDS, MINUTES);
            for (long m = second / SECONDS - minuteSteps + 1; m <= second / SECONDS; m++) {
                buckets[base + SECONDS + (int) Math.floorMod(m, (long) MINUTES)] = 0;
            }
        }
        lastSecond[slot] = second;
    }

    private int find(long key) {
        int mask = keys.length - 1;
        int i = Keys.spread(key) & mask;
        while (keys[i] != 0) {
            if (keys[i] == key) {
                return i;
            }
            i = (i + 1) & mask;
        }
        return -1;
    }

    private int slotFor(long key) {
        if (size * 2 >= keys.length) {
            grow();
        }
        int mask = keys.length - 1;
        int i = Keys.spread(key) & mask;
        while (keys[i] != 0) {
            if (keys[i] == key) {
                return i;
            }
            i = (i + 1) & mask;
        }
        keys[i] = key;
        lastSecond[i] = NEVER;
        size++;
        return i;
    }

    private void grow() {
        RESIZES.increment();
        long[] oldKeys = keys;
        long[] oldLast = lastSecond;
        int[] oldBuckets = buckets;
        keys = new long[oldKeys.length * 2];
        lastSecond = new long[oldKeys.length * 2];
        buckets = new int[oldKeys.length * 2 * BUCKETS];
        size = 0;
        for (int i = 0; i < oldKeys.length; i++) {
            if (oldKeys[i] != 0) {
                int slot = slotFor(oldKeys[i]);
                lastSecond[slot] = oldLast[i];
                System.arraycopy(oldBuckets, i * BUCKETS, buckets, slot * BUCKETS, BUCKETS);
            }
        }
    }
}
