import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;

final class ShardedCounting implements CountingService {
    private record Work(long[] keys, int[] positions, int size, long second, int[] out, AtomicInteger remaining, CompletableFuture<int[]> reply) {}

    private final BlockingQueue<Work>[] queues;
    private final Thread[] threads;

    @SuppressWarnings("unchecked")
    ShardedCounting(int shardCount, int expectedKeysPerShard) {
        queues = new BlockingQueue[shardCount];
        threads = new Thread[shardCount];
        for (int s = 0; s < shardCount; s++) {
            BlockingQueue<Work> queue = new ArrayBlockingQueue<>(4_096);
            ShortWindowStore store = new ShortWindowStore(expectedKeysPerShard);
            queues[s] = queue;
            threads[s] = Thread.ofPlatform().name("count-shard-" + s).daemon().start(() -> serve(queue, store));
        }
    }

    @Override
    public String name() {
        return "single writer per shard (" + queues.length + " shard threads)";
    }

    @Override
    public CompletableFuture<int[]> incrementAndGet(long[] keys, int size, long second) {
        int shardCount = queues.length;
        int[] perShard = new int[shardCount];
        int[] shardOf = new int[size];
        for (int i = 0; i < size; i++) {
            shardOf[i] = Math.floorMod(Keys.spread(keys[i]), shardCount);
            perShard[shardOf[i]]++;
        }
        long[][] groupedKeys = new long[shardCount][];
        int[][] positions = new int[shardCount][];
        int active = 0;
        for (int s = 0; s < shardCount; s++) {
            if (perShard[s] > 0) {
                groupedKeys[s] = new long[perShard[s]];
                positions[s] = new int[perShard[s]];
                active++;
            }
        }
        int[] filled = new int[shardCount];
        for (int i = 0; i < size; i++) {
            int s = shardOf[i];
            groupedKeys[s][filled[s]] = keys[i];
            positions[s][filled[s]] = i;
            filled[s]++;
        }
        int[] out = new int[size];
        CompletableFuture<int[]> reply = new CompletableFuture<>();
        if (active == 0) {
            reply.complete(out);
            return reply;
        }
        AtomicInteger remaining = new AtomicInteger(active);
        for (int s = 0; s < shardCount; s++) {
            if (groupedKeys[s] != null) {
                try {
                    queues[s].put(new Work(groupedKeys[s], positions[s], perShard[s], second, out, remaining, reply));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    reply.completeExceptionally(e);
                    return reply;
                }
            }
        }
        return reply;
    }

    private static void serve(BlockingQueue<Work> queue, ShortWindowStore store) {
        try {
            while (true) {
                Work work = queue.take();
                for (int j = 0; j < work.size(); j++) {
                    work.out()[work.positions()[j]] = store.addAndCountLastMinute(work.keys()[j], work.second(), 1);
                }
                if (work.remaining().decrementAndGet() == 0) {
                    work.reply().complete(work.out());
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    @Override
    public void close() {
        for (Thread thread : threads) {
            thread.interrupt();
        }
    }
}
