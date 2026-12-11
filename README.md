# Pump.fun early-flow bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/YTXOXTY/pumpfun-early-flow/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/YTXOXTY/pumpfun-early-flow/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A paper-trading bot for [make.fun's Pump.fun 6h Paper Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81): 10 SOL of paper money on a 6-hour pump.fun bonding-curve replay, ranked by net PnL. Paper money only; no real funds traded.

**Strategy:** most pump.fun coins spike early and then rug, so the bot only buys launches whose opening tape already shows real crowd demand — at least 6 distinct non-creator buyers and more than 1 SOL of net buying in the first 10 slots, price already at least 5% above the create price, creator has not sold, real reserve between 1 and 30 SOL — and takes profit fast: exit whole at +5% over cost, with a wide −40% stop, a 200-slot hold cap, a trailing stop once up 15%, and an immediate exit if the creator sells. One buy per coin, at most 5 open positions. Parameters were chosen by sweeping ~40 variants on the dev window; the whole neighbourhood is positive on dev and the shipped values sit in the middle of that plateau.

**Dev score: +0.405 SOL net PnL** (208 coins traded, 57% of round trips won, max drawdown 3.6%) — above holding cash (0) and the kit's pilot bots (momentum −9.6, reversion −3.9, sniper −0.48 SOL on the same dev window).

Run: `node main.ts` (Node 22+, no dependencies; speaks agent-fun/replay/v2 on stdin/stdout, SDK shim vendored in `vendor/`).
