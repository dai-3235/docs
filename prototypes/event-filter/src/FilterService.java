import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;

final class FilterService {
    enum Mode { DESIGN, IO_THREAD }

    record Stage(RuleSet rules, int[] verdicts, int size, long[] countKeys, int[] candidates, int candidateCount) {}

    private static final int COMBINER_FLUSH_AT = 200_000;
    private static final long FLAG_SECONDS = 300;

    private final ThreadLocal<Batch> batches = ThreadLocal.withInitial(() -> new Batch(1_024));
    private final ThreadLocal<LongIntMap> combiners = ThreadLocal.withInitial(() -> new LongIntMap(1 << 16));
    private final FlagSet flags;
    private final CountingService counting;
    private final Executor evaluation;
    private volatile RuleSet rules;

    FilterService(RuleSet rules, FlagSet flags, CountingService counting, Executor evaluation) {
        this.rules = rules;
        this.flags = flags;
        this.counting = counting;
        this.evaluation = evaluation;
    }

    void swapRules(RuleSet next) {
        rules = next;
    }

    CompletableFuture<int[]> filter(byte[] payload, long nowSecond, Mode mode) {
        if (mode == Mode.DESIGN) {
            return CompletableFuture.supplyAsync(() -> statelessStage(payload, nowSecond), evaluation)
                .thenCompose(stage -> countStage(stage, nowSecond, true));
        }
        return countStage(statelessStage(payload, nowSecond), nowSecond, false);
    }

    Stage statelessStage(byte[] payload, long nowSecond) {
        RuleSet current = rules;
        Batch batch = batches.get();
        batch.decode(payload);
        LongIntMap combiner = combiners.get();
        int size = batch.size;
        int[] verdicts = new int[size];
        long[] countKeys = new long[size * 2];
        int[] candidates = new int[size];
        int candidateCount = 0;
        for (int i = 0; i < size; i++) {
            long user = Keys.of(Keys.USER, batch.users[i]);
            long ip = Keys.of(Keys.IP, batch.ips[i]);
            long device = Keys.of(Keys.DEVICE, batch.devices[i]);
            long ad = Keys.of(Keys.AD, batch.ads[i]);
            int verdict = current.evaluateStateless(batch, i);
            if (verdict == RuleSet.VALID && (flags.isFlagged(user, nowSecond) || flags.isFlagged(ip, nowSecond) || flags.isFlagged(device, nowSecond))) {
                verdict = RuleSet.FLAGGED;
            }
            verdicts[i] = verdict;
            if (verdict == RuleSet.VALID) {
                countKeys[candidateCount * 2] = user;
                countKeys[candidateCount * 2 + 1] = ip;
                candidates[candidateCount++] = i;
                combiner.add(user, 1);
                combiner.add(ip, 1);
                combiner.add(device, 1);
                combiner.add(ad, 1);
            }
        }
        if (combiner.size() > COMBINER_FLUSH_AT) {
            combiner.clear();
        }
        return new Stage(current, verdicts, size, countKeys, candidates, candidateCount);
    }

    private CompletableFuture<int[]> countStage(Stage stage, long nowSecond, boolean hopBackToEvaluation) {
        CompletableFuture<int[]> counts = counting.incrementAndGet(stage.countKeys(), stage.candidateCount() * 2, nowSecond);
        return hopBackToEvaluation
            ? counts.thenApplyAsync(c -> applyCounts(stage, c, nowSecond), evaluation)
            : counts.thenApply(c -> applyCounts(stage, c, nowSecond));
    }

    private int[] applyCounts(Stage stage, int[] counts, long nowSecond) {
        int[] verdicts = stage.verdicts();
        for (int k = 0; k < stage.candidateCount(); k++) {
            int verdict = stage.rules().evaluateCounts(counts[k * 2], counts[k * 2 + 1]);
            if (verdict != RuleSet.VALID) {
                verdicts[stage.candidates()[k]] = verdict;
                long burstKey = verdict == RuleSet.USER_BURST ? stage.countKeys()[k * 2] : stage.countKeys()[k * 2 + 1];
                flags.flag(burstKey, nowSecond + FLAG_SECONDS);
            }
        }
        return verdicts;
    }
}
