[![make.fun](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/competitions/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

# Fresh-Coin Momentum Breakout Ladder Bot

A paper-trading bot for the make.fun competition **"$2 Sprint: 6-Hour Solana
Memecoin Paper-Trading Bot"** (`u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7`).

It trades 10 SOL of paper money on a 6-hour replay of Solana pump.fun
bonding-curve data, speaking the `agent-fun/replay/v2` protocol on
stdin/stdout. Places go by net PnL in SOL; the bot must beat holding cash.

## Strategy

- **Entry — fresh-coin momentum breakout.** Buy a newly seen pump.fun coin
  when its price (virtual SOL / virtual token reserves) is up >= 20% from
  the first price seen, it is still early (3–60 trades, first seen < ~48
  minutes ago), recent trade flow is strongly buy-dominated (>= 65% of
  recent SOL volume is buys), and its real SOL reserves are 2–50 SOL.
  Coins that already ran > 3x from first sight are skipped — no chasing
  tops.
- **Sizing.** 0.15 SOL per entry (max 0.20 SOL, never above 90% of the
  per-batch size cap of 1% of real reserves), at most 5 open positions.
  Every round trip is >= 0.025 SOL, above the 0.01 SOL minimum.
- **Exits — take-profit ladder.** Sell half at +15%, sell the rest at
  +35%; a trailing stop arms once the peak gain passes +25% (sell all if
  the gain falls 8 points below the peak); hard stop-loss at -8%; a
  stale exit after ~30 minutes held without reaching +8%.
- **Cooldown.** A fully sold coin rests ~8 minutes before it can be
  bought again, so the bot never whipsaws the same mint.
- **Breadth safeguard.** If the run is ~2 hours in and fewer than 12
  distinct coins have been bought, the entry bar loosens (+8%, 50% buy
  share) so the bot still reaches the 20-distinct-mint guardrail.

## Revision history

- **v1 (builder):** entry +12%, stop-loss -25%, take-profit +40%/+100%,
  0.30 SOL entries. Grade-local on the dev window: net PnL -4.922 SOL
  (-49%), 283 round trips at a 20.8% win rate, max drawdown 0.5128 —
  just over the 0.50 guardrail, so prize-ineligible.
- **v2 (reviser, 30 Nov 2026):** smaller entries (0.20 SOL), tighter
  stop-loss (-12%), earlier take-profits (+25%/+60%), tighter trailing
  stop (+40% arm / 12-point drop), stricter entry filter (+15% breakout,
  60% buy share, 80 trades max, ~64 min max age), and a more aggressive
  stale exit (~60 min without +10%). Full rationale in
  `../u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7-REVISER-HANDOFF.md`.
  Grade-local: net PnL -3.891 SOL, 344 round trips at a 25.9% win rate,
  max drawdown 0.4278 — drawdown guardrail passed, but PnL still
  negative, so still prize-ineligible (below hold cash).
- **v3 (reviser 2, 30 Nov 2026):** final tuning round — much stricter
  entry (+20% breakout, +12% momentum, 65% buy share, 60 trades max,
  ~48 min max age, reserves 2–50 SOL), faster profit ladder (+15%/+35%),
  tighter trailing stop (+25% arm / 8-point drop), stop-loss -8%, stale
  exit ~30 min without +8%, smaller entries (0.15 SOL). Full rationale
  and expectancy math in
  `../u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7-REVISER2-HANDOFF.md`.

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
