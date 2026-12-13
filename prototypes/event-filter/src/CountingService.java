import java.util.concurrent.CompletableFuture;

interface CountingService extends AutoCloseable {
    CompletableFuture<int[]> incrementAndGet(long[] keys, int size, long second);

    String name();

    @Override
    default void close() {}
}
