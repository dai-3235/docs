import java.nio.ByteBuffer;
import java.util.SplittableRandom;

final class Traffic {
    static final int EVENT_BYTES = 48;
    static final int HOT_KEYS = 100;

    final byte[][] batches;
    final int batchSize;

    Traffic(int batchCount, int batchSize, double hotShare, long seed) {
        this.batchSize = batchSize;
        this.batches = new byte[batchCount][];
        SplittableRandom random = new SplittableRandom(seed);
        for (int b = 0; b < batchCount; b++) {
            ByteBuffer buffer = ByteBuffer.allocate(batchSize * EVENT_BYTES);
            for (int i = 0; i < batchSize; i++) {
                buffer.putLong(pick(random, hotShare, 50_000_000L));
                buffer.putLong(pick(random, hotShare, 20_000_000L));
                buffer.putLong(pick(random, hotShare, 40_000_000L));
                buffer.putLong(1 + random.nextLong(100_000));
                buffer.putInt(random.nextInt(1_000));
                buffer.putInt(random.nextInt(4));
                buffer.putLong(random.nextInt(6));
            }
            batches[b] = buffer.array();
        }
    }

    private static long pick(SplittableRandom random, double hotShare, long space) {
        return random.nextDouble() < hotShare ? 1 + random.nextLong(HOT_KEYS) : 1 + HOT_KEYS + random.nextLong(space);
    }
}
