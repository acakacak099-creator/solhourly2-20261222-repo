# Harbor Lantern Rotation

[![make.fun · u-anhtan7d123-hourly-solana-trading-c7512e04](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/acakacak099-creator/solhourly2-20261222-repo/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/acakacak099-creator/solhourly2-20261222-repo/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)

Hourly Solana trading bot for the make.fun Dec 22 challenge: a deterministic,
long-only rotation over FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF.

Every 12 bars it ranks the universe by a volatility-penalised blend of 12h and
36h log momentum (only names whose short and long trends agree score fully),
scales total exposure by market breadth, holds the top 3 names at capped
weights (24% max each), trails every position with a 9% stop, and halves
exposure after a 6% portfolio drawdown. Rebalancing happens only on drift,
so fee and slippage drag stays small against the momentum harvested.

`main.ts` speaks the kit's `agent-fun/bars-replay/v1` protocol through the
vendored `vendor/makefun-bars.ts` shim. No network, no clock, no randomness:
two runs produce byte-identical action logs.
