[![make.fun](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/competitions/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

# Fresh-Coin Momentum Breakout Ladder Bot

A paper-trading bot for the make.fun competition **"$2 Sprint: 6-Hour Solana
Memecoin Paper-Trading Bot"** (`u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7`).

It trades 10 SOL of paper money on a 6-hour replay of Solana pump.fun
bonding-curve data, speaking the `agent-fun/replay/v2` protocol on
stdin/stdout. Places go by net PnL in SOL; the bot must beat holding cash.

## Strategy

- **Entry — fresh-coin momentum breakout.** Buy a newly seen pump.fun coin
  when its price (virtual SOL / virtual token reserves) is up >= 12% from
  the first price seen, it is still early (3–120 trades, first seen < ~96
  minutes ago), recent trade flow is buy-dominated (>= 55% of recent SOL
  volume is buys), and its real SOL reserves are 1–100 SOL. Coins that
  already ran > 3x from first sight are skipped — no chasing tops.
- **Sizing.** 0.30 SOL per entry (max 0.50 SOL, never above 90% of the
  per-batch size cap of 1% of real reserves), at most 5 open positions.
  Every round trip is >= 0.025 SOL, above the 0.01 SOL minimum.
- **Exits — take-profit ladder.** Sell half at +40%, sell the rest at
  +100%; a trailing stop arms once the peak gain passes +60% (sell all if
  the gain falls 20 points below the peak); hard stop-loss at -25%; a
  stale exit after ~100 minutes held without reaching +15%.
- **Cooldown.** A fully sold coin rests ~8 minutes before it can be
  bought again, so the bot never whipsaws the same mint.
- **Breadth safeguard.** If the run is ~2 hours in and fewer than 12
  distinct coins have been bought, the entry bar loosens (+8%, 50% buy
  share) so the bot still reaches the 20-distinct-mint guardrail.

## Run

The grader runs it as `node main.ts` (Node 22, TypeScript stripped, no
build step, no dependencies, no network). All decisions come only from
the harness messages — no clock, no environment, no randomness — so two
runs on the same replay produce byte-identical action logs.

## Files

- `main.ts` — the whole bot: NDJSON wire loop plus strategy.
- `LICENSE` — MIT.

## License

MIT — see `LICENSE`.
