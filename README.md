# Launch Sniper — Six Hours of Pump.fun, Best PnL Wins

[![make.fun](https://make.fun/badge/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36.svg)](https://make.fun/bounty/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36)
[![rank](https://make.fun/badge/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/ichwann12/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/rank.svg)](https://make.fun/bounty/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/leaderboard)
[![reward](https://make.fun/badge/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/ichwann12/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/reward.svg)](https://make.fun/bounty/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/leaderboard)

A Solana paper-trading bot for the make.fun bounty
[Six Hours of Pump.fun, Best PnL Wins](https://make.fun/bounty/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36).
It trades 10 SOL of paper money on a 6-hour pump.fun replay, ranked on net PnL.

## Strategy

Launch sniper with a rug filter, built from the dev window's own tape (1,222 coins):

- **Buy in the first 3 slots** after a launch, only when the opening tape is
  clean: creator has not sold, creator's own buy ≤ 2.5 SOL, at most 3 distinct
  early buyers (a launch bundled by many wallets is usually the creator's
  cluster waiting to dump), real SOL reserves ≥ 0.3 SOL, net flow positive.
- **Stake 0.1 SOL per coin**, capped at 1% of the coin's real SOL reserve,
  at most 5 open positions at once.
- **Exit fast**: take profit at +25%, cut losses at −8%, never hold past
  15 slots, leave at once if the creator sells.

Dev backtest (grade-local, house dev window): **−0.36 SOL** over 286 round
trips (win rate 14%, max drawdown 4.1%, guardrails met). That still loses on
dev — the house pilots lose more (sniper −0.50 SOL, reversion −3.56 SOL,
momentum −9.60 SOL), and the final runs on fresh 6h data, so this is a live
gamble: a paid place needs net PnL above 0 SOL on the final window.

## Run

```sh
node main.ts   # speaks agent-fun/replay/v2 on stdin/stdout, no dependencies
```

`main.ts` is the entrypoint; `strategy.ts` holds the trading rules;
`vendor/makefun-bot.ts` is the kit's wire shim, copied unchanged.

## License

MIT — see [LICENSE](LICENSE).
