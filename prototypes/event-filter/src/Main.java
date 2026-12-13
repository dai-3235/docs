import java.lang.management.ManagementFactory;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

public final class Main {
    private static final int IO_THREADS = 2;
    private static final int EVALUATION_THREADS = 6;
    private static final int SHARD_THREADS = 3;
    private static final int BATCH = 100;

    public static void main(String[] args) throws Exception {
        String mode = args.length > 0 ? args[0] : "all";
        printEnvironment();
        boolean ok = true;
        if (mode.equals("all") || mode.equals("check")) {
            ok &= checks();
        }
        if (mode.equals("all") || mode.equals("micro")) {
            micro();
        }
        if (mode.equals("all") || mode.equals("counting")) {
            counting();
        }
        if (mode.equals("all") || mode.equals("pod")) {
            pod();
        }
        if (mode.equals("control")) {
            control();
        }
        System.out.println();
        System.out.println(ok ? "PROTOTYPE RUN COMPLETE" : "PROTOTYPE RUN COMPLETE, WITH FAILED CHECKS");
        System.exit(ok ? 0 : 1);
    }

    private static void printEnvironment() {
        System.out.println("EVENT FILTER PROTOTYPE (throwaway, see README.md)");
        System.out.printf("  JVM %s, %d CPUs visible, max heap %,d MB, GC %s%n",
            Runtime.version(), Runtime.getRuntime().availableProcessors(), Runtime.getRuntime().maxMemory() >> 20,
            ManagementFactory.getGarbageCollectorMXBeans().stream().map(b -> b.getName()).toList());
        System.out.printf("  threads: %d io, %d evaluation, %d counting shards; batches of %d events%n", IO_THREADS, EVALUATION_THREADS, SHARD_THREADS, BATCH);
    }

    private static boolean checks() throws InterruptedException {
        System.out.println();
        System.out.println("CHECK 2: correctness");
        boolean ok = Checks.windowMatchesReference();
        ok &= Checks.noLostUpdates(new ShardedCounting(SHARD_THREADS, 1_024), 8, 20_000);
        ok &= Checks.noLostUpdates(new LockedCounting(64, 1_024), 8, 20_000);
        Checks.noLostUpdates(new UnsafeSharedCounting(1_024), 8, 20_000);
        try (ShardedCounting counting = new ShardedCounting(SHARD_THREADS, 1 << 16)) {
            ThreadPoolExecutor evaluation = evaluationPool();
            Checks.rulesSwapUnderLoad(new FilterService(RuleSet.sample(0, 50, 1), new FlagSet(), counting, evaluation), new Traffic(256, BATCH, 0.0, 5));
            evaluation.shutdown();
        }
        return ok;
    }

    private static void micro() {
        System.out.println();
        System.out.println("CHECK 1: cost per unit of work");
        Traffic traffic = new Traffic(4_096, BATCH, 0.05, 3);
        FilterService service = new FilterService(RuleSet.sample(1, 50, 1), new FlagSet(), null, Runnable::run);
        Micro.statelessPerEvent(service, traffic, 3, 4);
        Micro.counterUpdate(2_000_000, 2, 3);
        Micro.memoryPerKey(2_000_000);
    }

    private static void counting() throws InterruptedException {
        System.out.println();
        System.out.println("CHECK 3a: counting service, 6 callers, 200 keys per call");
        for (double hotShare : List.of(0.0, 0.9)) {
            Traffic traffic = new Traffic(4_096, BATCH, hotShare, 13);
            String label = hotShare == 0 ? "even keys" : "90% hot keys";
            try (ShardedCounting sharded = new ShardedCounting(SHARD_THREADS, 1 << 16)) {
                CountingBench.run(sharded, traffic, label, 6, 2, 4);
            }
            CountingBench.run(new LockedCounting(64, 1 << 12), traffic, label, 6, 2, 4);
        }
    }

    private static void pod() throws InterruptedException {
        System.out.println();
        System.out.println("CHECK 3b: one pod, filter plus in-process counting, offered load stepped up");
        System.out.println("  latency is measured from each batch's scheduled send time, so a backed-up sender shows up as latency");
        podScenario("light rules (50 expressions)", 50, List.of(100_000.0, 400_000.0, 800_000.0), 400_000);
        podScenario("heavy rules (5,000 expressions)", 5_000, List.of(25_000.0, 50_000.0, 100_000.0, 200_000.0, 400_000.0), 200_000);
    }

    private static void podScenario(String label, int expressionRules, List<Double> rates, double trapRate) throws InterruptedException {
        System.out.println("  " + label);
        Traffic traffic = new Traffic(8_192, BATCH, 0.05, 17);
        try (ShardedCounting counting = new ShardedCounting(SHARD_THREADS, 1 << 18)) {
            ThreadPoolExecutor evaluation = evaluationPool();
            FilterService service = new FilterService(RuleSet.sample(1, expressionRules, 1), new FlagSet(), counting, evaluation);
            PodSim.run("warm-up", service, FilterService.Mode.DESIGN, traffic, IO_THREADS, rates.get(0), 4);
            for (double rate : rates) {
                print(PodSim.run("design: evaluation pool, hop back", service, FilterService.Mode.DESIGN, traffic, IO_THREADS, rate, 4));
            }
            print(PodSim.run("trap: evaluate on io thread", service, FilterService.Mode.IO_THREAD, traffic, IO_THREADS, trapRate, 4));
            evaluation.shutdown();
        }
    }

    private static void control() throws InterruptedException {
        System.out.println();
        System.out.println("CONTROL: heavy rules, counting shards pre-sized so they never resize");
        Traffic traffic = new Traffic(8_192, BATCH, 0.05, 17);
        try (ShardedCounting counting = new ShardedCounting(SHARD_THREADS, 1 << 21)) {
            ThreadPoolExecutor evaluation = evaluationPool();
            FilterService service = new FilterService(RuleSet.sample(1, 5_000, 1), new FlagSet(), counting, evaluation);
            PodSim.run("warm-up", service, FilterService.Mode.DESIGN, traffic, IO_THREADS, 100_000, 4);
            for (double rate : List.of(200_000.0, 400_000.0)) {
                print(PodSim.run("design: 2 io + 6 evaluation threads", service, FilterService.Mode.DESIGN, traffic, IO_THREADS, rate, 4));
            }
            print(PodSim.run("trap: evaluate on 2 io threads", service, FilterService.Mode.IO_THREAD, traffic, IO_THREADS, 200_000, 4));
            print(PodSim.run("trap: evaluate on 6 io threads", service, FilterService.Mode.IO_THREAD, traffic, EVALUATION_THREADS, 200_000, 4));
            evaluation.shutdown();
        }
    }

    private static ThreadPoolExecutor evaluationPool() {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(EVALUATION_THREADS, EVALUATION_THREADS, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(256), Thread.ofPlatform().name("evaluation-", 0).factory(), new ThreadPoolExecutor.AbortPolicy());
        pool.prestartAllCoreThreads();
        return pool;
    }

    private static void print(PodSim.Result r) {
        System.out.printf("  %-36s offered %,9.0f/s  done %,9.0f/s  p50 %7.2f ms  p99 %7.2f ms  p99.9 %7.2f ms  rejected batches %,6d  store resizes %d  CPU %5.2f us/event  alloc %5.0f B/event  invalid %4.1f%%%n",
            r.label(), r.offered(), r.achieved(), r.p50(), r.p99(), r.p999(), r.rejectedBatches(), r.storeResizes(), r.cpuMicrosPerEvent(), r.bytesPerEvent(), r.invalidShare() * 100);
    }
}
