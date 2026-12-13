import java.lang.management.ManagementFactory;

final class Usage {
    private static final com.sun.management.OperatingSystemMXBean OS =
        (com.sun.management.OperatingSystemMXBean) ManagementFactory.getOperatingSystemMXBean();
    private static final com.sun.management.ThreadMXBean THREADS =
        (com.sun.management.ThreadMXBean) ManagementFactory.getThreadMXBean();

    final long processCpuNanos;
    final long allocatedBytes;

    private Usage(long processCpuNanos, long allocatedBytes) {
        this.processCpuNanos = processCpuNanos;
        this.allocatedBytes = allocatedBytes;
    }

    static Usage now() {
        long bytes = 0;
        for (long allocated : THREADS.getThreadAllocatedBytes(THREADS.getAllThreadIds())) {
            if (allocated > 0) {
                bytes += allocated;
            }
        }
        return new Usage(OS.getProcessCpuTime(), bytes);
    }

    static long currentThreadCpuNanos() {
        return THREADS.getCurrentThreadCpuTime();
    }

    static long currentThreadAllocatedBytes() {
        return THREADS.getCurrentThreadAllocatedBytes();
    }

    static long usedHeapBytes() {
        for (int i = 0; i < 3; i++) {
            System.gc();
        }
        Runtime runtime = Runtime.getRuntime();
        return runtime.totalMemory() - runtime.freeMemory();
    }
}
