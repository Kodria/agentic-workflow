// Jest sequencer for CI shards (`--shard=i/N`): deals the files to the shards by weight instead of by count, so no shard
// collects the slow git-heavy suites together. The partition is computed over whatever files Jest found: a file that
// jest.weights.json does not know is still dealt to exactly one shard, with the default weight. Weights only steer the
// balance; a stale or missing one can slow a shard down, never drop a test.
const path = require('path');
const Sequencer = require('@jest/test-sequencer').default;
const weights = require('./jest.weights.json');

const DEFAULT_WEIGHT = 1;

/** The file's path from the jest rootDir with `/` on every platform, so all runners compute the same partition. */
const keyOf = (test) => path.relative(test.context.config.rootDir, test.path).split(path.sep).join('/');
const weightOf = (key) => weights.seconds[key] ?? DEFAULT_WEIGHT;
/** Heaviest first; ties by path, compared by code unit (not by locale). */
function heaviestFirst(tests) {
  return tests
    .map((test) => ({ test, key: keyOf(test) }))
    .sort((a, b) => weightOf(b.key) - weightOf(a.key) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

class WeightedShardSequencer extends Sequencer {
  shard(tests, { shardIndex, shardCount }) {
    this.sharded = true;
    const shards = Array.from({ length: shardCount }, () => ({ load: 0, tests: [] }));
    for (const { test, key } of heaviestFirst(tests)) {
      const lightest = shards.reduce((best, shard) => (shard.load < best.load ? shard : best));
      lightest.load += weightOf(key);
      lightest.tests.push(test);
    }
    return shards[shardIndex - 1].tests;
  }

  // In a shard the slow files start first, so the workers finish together. Unsharded runs keep Jest's own order.
  sort(tests) {
    return this.sharded ? heaviestFirst(tests).map(({ test }) => test) : super.sort(tests);
  }
}

module.exports = WeightedShardSequencer;
