import java.nio.ByteBuffer;

final class Batch {
    final long[] users;
    final long[] ips;
    final long[] devices;
    final long[] ads;
    final int[] agents;
    final int[] types;
    final long[] lateSeconds;
    int size;

    Batch(int capacity) {
        users = new long[capacity];
        ips = new long[capacity];
        devices = new long[capacity];
        ads = new long[capacity];
        agents = new int[capacity];
        types = new int[capacity];
        lateSeconds = new long[capacity];
    }

    void decode(byte[] payload) {
        ByteBuffer buffer = ByteBuffer.wrap(payload);
        size = payload.length / Traffic.EVENT_BYTES;
        for (int i = 0; i < size; i++) {
            users[i] = buffer.getLong();
            ips[i] = buffer.getLong();
            devices[i] = buffer.getLong();
            ads[i] = buffer.getLong();
            agents[i] = buffer.getInt();
            types[i] = buffer.getInt();
            lateSeconds[i] = buffer.getLong();
        }
    }
}
