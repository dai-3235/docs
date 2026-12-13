import java.util.Arrays;
import java.util.SplittableRandom;

final class RuleSet {
    static final int VALID = 0;
    static final int BAD_IP_RANGE = 1;
    static final int BAD_AGENT = 2;
    static final int FLAGGED = 3;
    static final int USER_BURST = 4;
    static final int IP_BURST = 5;
    static final int FIRST_EXPRESSION_RULE = 100;

    interface ExpressionRule {
        boolean matches(Batch batch, int i);
    }

    final int version;
    final int userBurstPerMinute;
    final int ipBurstPerMinute;
    private final long[] badIpStarts;
    private final long[] badIpEnds;
    private final int[] badAgents;
    private final ExpressionRule[] expressionRules;

    private RuleSet(int version, int userBurstPerMinute, int ipBurstPerMinute, long[] badIpStarts, long[] badIpEnds, int[] badAgents, ExpressionRule[] expressionRules) {
        this.version = version;
        this.userBurstPerMinute = userBurstPerMinute;
        this.ipBurstPerMinute = ipBurstPerMinute;
        this.badIpStarts = badIpStarts;
        this.badIpEnds = badIpEnds;
        this.badAgents = badAgents;
        this.expressionRules = expressionRules;
    }

    static RuleSet sample(int version, int expressionRuleCount, long seed) {
        SplittableRandom random = new SplittableRandom(seed);
        int ranges = 10_000;
        long[] starts = new long[ranges];
        for (int i = 0; i < ranges; i++) {
            starts[i] = random.nextLong(20_000_000L);
        }
        Arrays.sort(starts);
        long[] ends = new long[ranges];
        for (int i = 0; i < ranges; i++) {
            ends[i] = starts[i] + random.nextInt(20);
        }
        int[] agents = random.ints(20, 0, 1_000).sorted().distinct().toArray();
        ExpressionRule[] rules = new ExpressionRule[expressionRuleCount];
        for (int r = 0; r < expressionRuleCount; r++) {
            int type = random.nextInt(4);
            long modulus = 1_000 + random.nextInt(1_000);
            long remainder = random.nextLong(modulus);
            int agentAbove = random.nextInt(900);
            long lateAtLeast = 3 + random.nextInt(3);
            rules[r] = (batch, i) -> batch.types[i] == type
                && batch.ads[i] % modulus == remainder
                && batch.agents[i] > agentAbove
                && batch.lateSeconds[i] >= lateAtLeast;
        }
        return new RuleSet(version, 30, 120, starts, ends, agents, rules);
    }

    int evaluateStateless(Batch batch, int i) {
        if (inBadRange(batch.ips[i])) {
            return BAD_IP_RANGE;
        }
        if (Arrays.binarySearch(badAgents, batch.agents[i]) >= 0) {
            return BAD_AGENT;
        }
        for (int r = 0; r < expressionRules.length; r++) {
            if (expressionRules[r].matches(batch, i)) {
                return FIRST_EXPRESSION_RULE + r;
            }
        }
        return VALID;
    }

    int evaluateCounts(int userCountLastMinute, int ipCountLastMinute) {
        if (userCountLastMinute > userBurstPerMinute) {
            return USER_BURST;
        }
        if (ipCountLastMinute > ipBurstPerMinute) {
            return IP_BURST;
        }
        return VALID;
    }

    private boolean inBadRange(long ip) {
        int index = Arrays.binarySearch(badIpStarts, ip);
        int candidate = index >= 0 ? index : -index - 2;
        return candidate >= 0 && ip <= badIpEnds[candidate];
    }
}
