import java.util.concurrent.ConcurrentHashMap;

final class FlagSet {
    private final ConcurrentHashMap<Long, Long> expiries = new ConcurrentHashMap<>();

    void flag(long key, long untilSecond) {
        expiries.put(key, untilSecond);
    }

    boolean isFlagged(long key, long nowSecond) {
        Long until = expiries.get(key);
        return until != null && until > nowSecond;
    }

    int size() {
        return expiries.size();
    }
}
