final class Keys {
    static final int USER = 1;
    static final int IP = 2;
    static final int DEVICE = 3;
    static final int AD = 4;

    private Keys() {}

    static long of(int dimension, long id) {
        long mixed = (id ^ ((long) dimension << 58)) * 0x9E3779B97F4A7C15L;
        mixed ^= mixed >>> 31;
        return mixed == 0 ? 1 : mixed;
    }

    static int spread(long key) {
        long h = key * 0xBF58476D1CE4E5B9L;
        return (int) (h ^ (h >>> 32));
    }
}
