// Fresh-Coin Momentum Breakout Ladder Bot
//
// Entry for "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot"
// (u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7).
//
// Protocol: agent-fun/replay/v2. The bot speaks NDJSON on stdin/stdout:
// the harness sends `hello`, then one `batch` per slot (with events, marks,
// fills and the account), then `done`. The bot answers each batch with
// exactly one `reply` echoing the batch seq and carrying its orders.
//
// Strategy (v3 revision, 30 Nov 2026 — second and final tuning round after
// grade-local v2 still lost money; see REVISER2-HANDOFF.md for the full
// rationale and the per-trade expectancy math):
//   * ENTRY — a fresh pump.fun coin that is breaking out HARD: its price
//     (virtual SOL reserves / virtual token reserves) is up >= 20% from
//     the first price seen, it is still very early (few trades, young in
//     slots), its recent trade flow is strongly buy-dominated (>= 65% of
//     recent SOL volume is buys), and its real SOL reserves sit between
//     2 and 50 SOL (proven interest, not yet a giant). Coins that already
//     ran > 3x from first sight are skipped (no chasing tops). One buy
//     per coin, sized at min(0.20 SOL, 90% of the per-batch size cap,
//     free cash), at most 5 open positions. If the run is ~2 hours in
//     and fewer than 12 distinct coins have been bought, the entry bar
//     loosens (+8%, 50% buy share) so the bot still reaches the
//     20-distinct-mint guardrail instead of sitting on cash.
//   * EXITS — a fast take-profit ladder: sell half at +15%, sell the
//     rest at +35%; a trailing stop once the peak gain passes +25%
//     (sell all if it falls 8 points below the peak); a hard stop-loss
//     at -8%; and a stale exit if a position sits > ~30 minutes without
//     reaching +8%. A sold coin rests on cooldown (~8 minutes) before
//     it can be bought again, so the bot never whipsaws the same mint.
//   * GUARDRAILS — every round trip is >= 0.025 SOL (above the 0.01 SOL
//     minimum), fees are ~1.25% per side plus 105,000 lamports per order,
//     so the +15% first target clears costs many times over. Dust positions
//     whose value would not cover two transaction fees are left alone for
//     the harness to flatten at the end of the replay.
//
// Determinism: every decision comes only from the harness messages. No
// clock, no environment, no Math.random. Two runs on the same replay
// produce byte-identical action logs.
//
// Run by the grader as: node /bot/main.ts   (Node 22, types stripped)

type U64 = string;

// ---------------------------------------------------------------------------
// Wire types (subset of protocol.schema.json, agent-fun/replay/v2)
// ---------------------------------------------------------------------------

interface HelloMsg {
  type: "hello";
  protocol: string;
  seed: U64;
  universe: unknown;
  capital: { lamports: U64 };
  caps: {
    max_open_positions: number;
    max_order_bps_of_real_reserve: number;
    max_orders_per_batch: number;
    shorts: boolean;
    leverage: boolean;
  };
  latency_slots: number;
  fees: {
    protocol_bps_fallback: number;
    creator_bps_fallback: number;
    base_fee_lamports: U64;
    priority_fee_lamports: U64;
    failed_tx_bps: number;
  };
}

interface TradeEventMsg {
  event: "TradeEvent";
  mint: string;
  sol_amount: U64;
  token_amount: U64;
  is_buy: boolean;
  virtual_sol_reserves: U64;
  virtual_token_reserves: U64;
  real_sol_reserves: U64;
  real_token_reserves: U64;
  virtual_quote_reserves: U64;
  real_quote_reserves: U64;
  slot: number;
}

interface CreateEventMsg {
  event: "CreateEvent";
  mint: string;
  virtual_token_reserves: U64;
  virtual_sol_reserves: U64;
  real_token_reserves: U64;
  virtual_quote_reserves: U64;
  slot: number;
}

interface CompleteEventMsg {
  event: "CompleteEvent";
  mint: string;
  slot: number;
}

type ChainEventMsg = TradeEventMsg | CreateEventMsg | CompleteEventMsg;

interface MarkMsg {
  mint: string;
  slot: number;
  virtual_token_reserves: U64;
  virtual_quote_reserves: U64;
  real_token_reserves: U64;
  real_quote_reserves: U64;
}

interface FillMsg {
  client_id: string;
  mint: string;
  side: "buy" | "sell";
  status: "filled" | "rejected" | "failed";
  reason: string | null;
  decided_slot: number;
  slot: number;
  quote_lamports: U64;
  token_amount: U64;
  fee_lamports: U64;
  tx_fee_lamports: U64;
  fee_fallback: boolean;
}

interface PositionMsg {
  mint: string;
  token_amount: U64;
  cost_lamports: U64;
}

interface BatchMsg {
  type: "batch";
  seq: number;
  slot: number;
  events: ChainEventMsg[];
  marks: MarkMsg[];
  fills: FillMsg[];
  account: { cash_lamports: U64; positions: PositionMsg[] };
}

interface DoneMsg {
  type: "done";
  seq: number;
  reason: "end_of_data" | "aborted";
  account: { cash_lamports: U64; positions: PositionMsg[] };
}

interface BuyOrder {
  side: "buy";
  client_id: string;
  mint: string;
  quote_lamports: U64;
  max_slippage_bps: number;
}

interface SellOrder {
  side: "sell";
  client_id: string;
  mint: string;
  token_amount: U64;
  max_slippage_bps: number;
}

type Order = BuyOrder | SellOrder;

// ---------------------------------------------------------------------------
// Tunables (lamports; 1 SOL = 1_000_000_000 lamports)
//
// v3 (30 Nov 2026): grade-local v2 returned net PnL -3.891 SOL, 344 round
// trips at a 25.9% win rate, max drawdown 0.4278 (guardrail now passes).
// Per-trade expectancy is still clearly negative: gross trading PnL
// -2.58 SOL over 344 trips = -0.0075 SOL (-3.75% of the 0.20 SOL entry),
// and fees add another ~-1.9% of size per trip, so breaking even needs a
// ~+5.6pp swing in expectancy per trade. The implied averages (89 wins
// ~+14% of size, 255 losses ~-10%) show the core problem is not the size
// of the winners but the sheer number of losers: a +15% breakout on a
// fresh memecoin is usually a top, not a launchpad. v3 therefore attacks
// all three sides at once — (a) much stricter entry so fewer, better
// breakouts are taken, (b) a faster profit ladder so winners are banked
// before the inevitable reversal, and (c) a tighter stop plus a smaller
// size so each loser costs roughly half what it cost in v2. All changes
// are directional and robust, not fitted to the dev window (see
// REVISER2-HANDOFF.md). Protocol structure, fee handling and determinism
// are untouched.
// ---------------------------------------------------------------------------

const LAMPORTS_PER_SOL = 1_000_000_000n;
const TARGET_BUY = 150_000_000n; // v3: 0.15 SOL per entry (was 0.20) — each loser costs 25% less; scales PnL and drawdown down together
const MAX_BUY = 200_000_000n; // v3: 0.20 SOL per entry (was 0.30)
const MIN_BUY = 25_000_000n; // 0.025 SOL — comfortably above the 0.01 SOL round-trip bar
const CASH_BUFFER = 50_000_000n; // 0.05 SOL kept back after sizing a buy
const ENTRY_GAIN_BPS = 2000; // v3: +20% from first-seen price (was +15%) — only confirmed breakouts; +15% breakouts were mostly tops
const ENTRY_MOM_BPS = 1200; // v3: +12% over the recent snapshot window (was +8%) — momentum must still be accelerating at entry
const ENTRY_BUY_SHARE_PCT = 65; // v3: >= 65% of recent SOL volume is buys (was 60%) — stronger buy dominance required
const ENTRY_MIN_TRADES = 3;
const ENTRY_MAX_TRADES = 60; // v3: still very early in the coin's life (was 80)
const ENTRY_MAX_AGE_SLOTS = 7200; // v3: ~48 minutes after first sighting (was ~64)
const RESERVE_MIN = 2_000_000_000n; // v3: 2 SOL of real reserves (was 1) — proven interest, filters dust curves
const RESERVE_MAX = 50_000_000_000n; // v3: 50 SOL of real reserves (was 100) — narrower band, less late-stage chasing
const TP1_BPS = 1500; // v3: +15%: sell half (was +25%) — bank half before the usual reversal; winners peaking +15–25% now pay instead of reversing to a loss
const TP2_BPS = 3500; // v3: +35%: sell the rest (was +60%) — +60% was rarely reached; +35% locks real runners
const TRAIL_PEAK_BPS = 2500; // v3: trailing arms once peak gain passes +25% (was +40%)
const TRAIL_DROP_BPS = 800; // v3: sell all if gain falls 8 points below peak (was 12) — smaller giveback on runners
const STOP_LOSS_BPS = -800; // v3: -8%: sell all (was -12%) — losers averaged ~-10% in v2; cutting at -8% caps the loss tail, the biggest remaining PnL lever
const STALE_SLOTS = 4500; // v3: ~30 minutes held (was ~60)
const STALE_GAIN_BPS = 800; // v3: ...without reaching +8%: exit (was +10%) — dead positions bleed to the stop; exit them early and free the slot
const COOLDOWN_SLOTS = 1200; // ~8 minutes before re-buying a sold mint
const SLIPPAGE_BPS = 500; // 5% max slippage on every order
const FLOW_WINDOW = 30; // recent trades kept per mint for buy-share
const HIST_WINDOW = 8; // price snapshots kept per mint
// Breadth safeguard (guardrail: >= 20 distinct mints with a >= 0.01 SOL
// round trip): if the run is well under way and few coins have been bought,
// loosen the entry bar so the bot still reaches the distinct-mint minimum
// instead of sitting on cash waiting for perfect breakouts.
const LOOSEN_AFTER_SLOTS = 18000; // ~2 hours into the replay
const LOOSEN_BELOW_MINTS = 12;
const LOOSE_ENTRY_GAIN_BPS = 800; // +8% instead of +15%
const LOOSE_ENTRY_BUY_SHARE_PCT = 50;
const LOOSE_ENTRY_MAX_TRADES = 200;
// Top guard: never chase a coin that already ran > 3x from its first-seen
// price — the breakout is over and the entry would be buying the top.
const TOP_RUN_NUM = 3n;

// ---------------------------------------------------------------------------
// Per-mint tracking
// ---------------------------------------------------------------------------

interface PricePoint {
  n: bigint; // virtual quote reserves (numerator of price)
  d: bigint; // virtual token reserves (denominator of price)
}

interface FlowTrade {
  buy: boolean;
  sol: bigint;
}

interface CoinTrack {
  firstN: bigint;
  firstD: bigint;
  firstSlot: number;
  lastSeenSlot: number;
  hist: PricePoint[];
  flow: FlowTrade[];
  cooldownUntil: number;
  // Position management, reset on a full exit.
  entrySlot: number;
  peakGainBps: number;
  tp1Done: boolean;
}

interface Curve {
  mint: string;
  createdSlot: number | null;
  vTok: bigint;
  vQuote: bigint;
  rTok: bigint;
  rQuote: bigint;
  trades: number;
  complete: boolean;
  lastSeenSlot: number;
}

interface Pending {
  side: "buy" | "sell";
  mint: string;
  amount: bigint;
}

// ---------------------------------------------------------------------------
// Bot state
// ---------------------------------------------------------------------------

class Bot {
  hello: HelloMsg | null = null;
  cash = 0n;
  positions = new Map<string, { tokens: bigint; cost: bigint }>();
  curves = new Map<string, Curve>();
  tracks = new Map<string, CoinTrack>();
  pending = new Map<string, Pending>();
  nextClientId = 1;
  batchesSeen = 0;
  firstSlot = -1;
  boughtMints = new Set<string>();

  txFee(): bigint {
    const h = this.hello!;
    return BigInt(h.fees.base_fee_lamports) + BigInt(h.fees.priority_fee_lamports);
  }

  maxBuyLamports(mint: string): bigint {
    const c = this.curves.get(mint);
    if (c === undefined || c.complete) return 0n;
    return (c.rQuote * BigInt(this.hello!.caps.max_order_bps_of_real_reserve)) / 10000n;
  }

  committedPositions(): number {
    const mints = new Set<string>(this.positions.keys());
    for (const p of this.pending.values()) {
      if (p.side === "buy") mints.add(p.mint);
    }
    return mints.size;
  }

  freeCash(): bigint {
    let free = this.cash;
    const tx = this.txFee();
    for (const p of this.pending.values()) {
      free -= tx;
      if (p.side === "buy") free -= p.amount;
    }
    return free;
  }

  pendingSellTokens(mint: string): bigint {
    let total = 0n;
    for (const p of this.pending.values()) {
      if (p.side === "sell" && p.mint === mint) total += p.amount;
    }
    return total;
  }

  track(mint: string, slot: number): CoinTrack {
    let t = this.tracks.get(mint);
    if (t === undefined) {
      const c = this.curves.get(mint);
      t = {
        firstN: c !== undefined ? c.vQuote : 0n,
        firstD: c !== undefined ? c.vTok : 1n,
        firstSlot: slot,
        lastSeenSlot: slot,
        hist: [],
        flow: [],
        cooldownUntil: 0,
        entrySlot: 0,
        peakGainBps: 0,
        tp1Done: false,
      };
      this.tracks.set(mint, t);
    }
    return t;
  }

  applyBatch(batch: BatchMsg): Set<string> {
    const touched = new Set<string>();
    this.cash = BigInt(batch.account.cash_lamports);
    this.positions.clear();
    for (const p of batch.account.positions) {
      const tokens = BigInt(p.token_amount);
      if (tokens > 0n) {
        this.positions.set(p.mint, {
          tokens,
          cost: BigInt(p.cost_lamports),
        });
      }
    }
    for (const f of batch.fills) {
      this.pending.delete(f.client_id);
      if (f.status === "filled" && f.side === "buy") this.boughtMints.add(f.mint);
    }
    for (const m of batch.marks) {
      let c = this.curves.get(m.mint);
      if (c === undefined) {
        c = {
          mint: m.mint,
          createdSlot: null,
          vTok: 0n,
          vQuote: 0n,
          rTok: 0n,
          rQuote: 0n,
          trades: 0,
          complete: false,
          lastSeenSlot: m.slot,
        };
        this.curves.set(m.mint, c);
      }
      if (m.slot < c.lastSeenSlot) continue;
      c.vTok = BigInt(m.virtual_token_reserves);
      c.vQuote = BigInt(m.virtual_quote_reserves);
      c.rTok = BigInt(m.real_token_reserves);
      c.rQuote = BigInt(m.real_quote_reserves);
      c.lastSeenSlot = m.slot;
      touched.add(m.mint);
    }
    for (const e of batch.events) {
      let c = this.curves.get(e.mint);
      if (c === undefined) {
        c = {
          mint: e.mint,
          createdSlot: null,
          vTok: 0n,
          vQuote: 0n,
          rTok: 0n,
          rQuote: 0n,
          trades: 0,
          complete: false,
          lastSeenSlot: e.slot,
        };
        this.curves.set(e.mint, c);
      }
      if (e.event === "CreateEvent") {
        c.createdSlot = e.slot;
        c.vTok = BigInt(e.virtual_token_reserves);
        c.vQuote = BigInt(e.virtual_quote_reserves);
        c.rTok = BigInt(e.real_token_reserves);
        c.rQuote = 0n;
        c.lastSeenSlot = e.slot;
      } else if (e.event === "TradeEvent") {
        c.vTok = BigInt(e.virtual_token_reserves);
        c.vQuote = BigInt(e.virtual_quote_reserves);
        c.rTok = BigInt(e.real_token_reserves);
        c.rQuote = BigInt(e.real_quote_reserves);
        c.lastSeenSlot = e.slot;
        c.trades += 1;
        const t = this.track(e.mint, e.slot);
        t.flow.push({ buy: e.is_buy, sol: BigInt(e.sol_amount) });
        if (t.flow.length > FLOW_WINDOW) t.flow.shift();
        if (t.firstN === 0n && c.vQuote > 0n) {
          t.firstN = c.vQuote;
          t.firstD = c.vTok;
        }
      } else {
        c.complete = true;
        c.lastSeenSlot = e.slot;
      }
      touched.add(e.mint);
    }
    // One price snapshot per touched mint per batch.
    for (const mint of touched) {
      const c = this.curves.get(mint)!;
      const t = this.track(mint, batch.slot);
      t.lastSeenSlot = batch.slot;
      if (c.vTok > 0n && c.vQuote > 0n) {
        const last = t.hist[t.hist.length - 1];
        if (last === undefined || last.n !== c.vQuote || last.d !== c.vTok) {
          t.hist.push({ n: c.vQuote, d: c.vTok });
          if (t.hist.length > HIST_WINDOW) t.hist.shift();
        }
      }
    }
    return touched;
  }

  // gain in bps of holding `tokens` at the curve's current price vs `cost`.
  gainBps(mint: string, tokens: bigint, cost: bigint): number {
    const c = this.curves.get(mint);
    if (c === undefined || c.vTok === 0n || cost === 0n) return 0;
    const value = (tokens * c.vQuote) / c.vTok;
    const diff = value - cost;
    return Number((diff * 10000n) / cost);
  }

  buySharePct(t: CoinTrack): number {
    let buy = 0n;
    let total = 0n;
    for (const f of t.flow) {
      total += f.sol;
      if (f.buy) buy += f.sol;
    }
    if (total === 0n) return 0;
    return Number((buy * 100n) / total);
  }

  decide(batch: BatchMsg, touched: Set<string>): Order[] {
    const orders: Order[] = [];
    const slot = batch.slot;
    const tx = this.txFee();
    const maxOrders = this.hello!.caps.max_orders_per_batch;
    const maxPositions = this.hello!.caps.max_open_positions;

    // ---- exits first: free slots and lock in gains before new entries ----
    for (const [mint, pos] of this.positions) {
      if (orders.length >= maxOrders) break;
      const c = this.curves.get(mint);
      if (c === undefined || c.complete) continue;
      const t = this.tracks.get(mint);
      if (t === undefined) continue;
      if (t.entrySlot === 0) t.entrySlot = slot;
      const gain = this.gainBps(mint, pos.tokens, pos.cost);
      if (gain > t.peakGainBps) t.peakGainBps = gain;
      const value = c.vTok === 0n ? 0n : (pos.tokens * c.vQuote) / c.vTok;
      if (value <= tx * 2n) continue; // dust: not worth the tx fees
      const available = pos.tokens - this.pendingSellTokens(mint);
      if (available <= 0n) continue;

      let sell: bigint | null = null;
      if (gain >= TP2_BPS) {
        sell = available;
      } else if (gain >= TP1_BPS && !t.tp1Done) {
        sell = available / 2n;
        t.tp1Done = true;
      } else if (t.peakGainBps >= TRAIL_PEAK_BPS && gain <= t.peakGainBps - TRAIL_DROP_BPS) {
        sell = available;
      } else if (gain <= STOP_LOSS_BPS) {
        sell = available;
      } else if (slot - t.entrySlot >= STALE_SLOTS && gain < STALE_GAIN_BPS) {
        sell = available;
      }
      if (sell !== null && sell > 0n) {
        orders.push({
          side: "sell",
          client_id: this.nextId(),
          mint,
          token_amount: sell.toString(),
          max_slippage_bps: SLIPPAGE_BPS,
        });
        if (sell === available) {
          t.cooldownUntil = slot + COOLDOWN_SLOTS;
          t.peakGainBps = 0;
          t.tp1Done = false;
          t.entrySlot = 0;
        }
      }
    }

    // ---- entries: fresh breakout coins, touched this batch ----
    if (this.committedPositions() < maxPositions) {
      const elapsed = this.firstSlot === -1 ? 0 : slot - this.firstSlot;
      const loosen = elapsed > LOOSEN_AFTER_SLOTS && this.boughtMints.size < LOOSEN_BELOW_MINTS;
      const entryGainBps = loosen ? LOOSE_ENTRY_GAIN_BPS : ENTRY_GAIN_BPS;
      const entryBuyShare = loosen ? LOOSE_ENTRY_BUY_SHARE_PCT : ENTRY_BUY_SHARE_PCT;
      const entryMaxTrades = loosen ? LOOSE_ENTRY_MAX_TRADES : ENTRY_MAX_TRADES;
      for (const mint of touched) {
        if (orders.length >= maxOrders) break;
        if (this.committedPositions() >= maxPositions) break;
        const c = this.curves.get(mint);
        if (c === undefined || c.complete) continue;
        if (this.positions.has(mint)) continue;
        const t = this.tracks.get(mint);
        if (t === undefined) continue;
        if (slot < t.cooldownUntil) continue;
        if (c.trades < ENTRY_MIN_TRADES || c.trades > entryMaxTrades) continue;
        if (slot - t.firstSlot > ENTRY_MAX_AGE_SLOTS) continue;
        if (c.rQuote < RESERVE_MIN || c.rQuote > RESERVE_MAX) continue;
        if (t.firstN === 0n || t.hist.length < 4) continue;
        const now = t.hist[t.hist.length - 1];
        // Top guard: skip coins that already ran more than 3x from first seen.
        if (now.n * t.firstD > t.firstN * now.d * TOP_RUN_NUM) continue;
        // Price up >= entry bar from first seen: now/first >= 1 + entryGainBps/10000
        if (now.n * t.firstD * 10000n < t.firstN * now.d * (10000n + BigInt(entryGainBps))) continue;
        // Short momentum: up >= ENTRY_MOM_BPS over the snapshot window.
        const old = t.hist[0];
        if (now.n * old.d * 10000n < old.n * now.d * (10000n + BigInt(ENTRY_MOM_BPS))) continue;
        // Buy-dominated recent flow.
        if (this.buySharePct(t) < entryBuyShare) continue;

        const cap = this.maxBuyLamports(mint);
        if (cap < MIN_BUY) continue;
        let size = TARGET_BUY;
        if (size > MAX_BUY) size = MAX_BUY;
        const capSize = (cap * 90n) / 100n;
        if (size > capSize) size = capSize;
        const free = this.freeCash();
        const afford = free - tx - CASH_BUFFER;
        if (size > afford) size = afford;
        if (size < MIN_BUY) continue;

        orders.push({
          side: "buy",
          client_id: this.nextId(),
          mint,
          quote_lamports: size.toString(),
          max_slippage_bps: SLIPPAGE_BPS,
        });
      }
    }

    return orders;
  }

  nextId(): string {
    return `o${this.nextClientId++}`;
  }

  recordOrders(orders: readonly Order[]): void {
    for (const o of orders) {
      this.pending.set(o.client_id, {
        side: o.side,
        mint: o.mint,
        amount: BigInt(o.side === "buy" ? o.quote_lamports : o.token_amount),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Wire loop: read NDJSON lines from stdin, write one reply per batch.
// ---------------------------------------------------------------------------

const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$/;

function validateOrders(orders: Order[], maxOrders: number): void {
  if (orders.length > maxOrders) {
    throw new Error(`too many orders: ${orders.length} > ${maxOrders}`);
  }
  const seen = new Set<string>();
  for (const o of orders) {
    if (!PUBKEY_RE.test(o.mint)) throw new Error(`bad mint ${o.mint}`);
    if (!CLIENT_ID_RE.test(o.client_id)) throw new Error(`bad client_id ${o.client_id}`);
    if (seen.has(o.client_id)) throw new Error(`duplicate client_id ${o.client_id}`);
    seen.add(o.client_id);
    if (!Number.isInteger(o.max_slippage_bps) || o.max_slippage_bps < 0 || o.max_slippage_bps > 10000) {
      throw new Error(`bad max_slippage_bps ${o.max_slippage_bps}`);
    }
    const amount = o.side === "buy" ? BigInt(o.quote_lamports) : BigInt(o.token_amount);
    if (amount <= 0n) throw new Error(`non-positive amount on ${o.side} ${o.mint}`);
    if (o.side === "buy" && !/^(0|[1-9][0-9]{0,19})$/.test(o.quote_lamports)) {
      throw new Error(`bad quote_lamports ${o.quote_lamports}`);
    }
    if (o.side === "sell" && !/^(0|[1-9][0-9]{0,19})$/.test(o.token_amount)) {
      throw new Error(`bad token_amount ${o.token_amount}`);
    }
  }
}

async function main(): Promise<void> {
  const bot = new Bot();
  let buffer = "";
  let sawHello = false;
  let sawDone = false;

  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin as AsyncIterable<string>) {
    buffer += chunk;
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line.trim() !== "") {
        const msg = JSON.parse(line) as { type?: string };
        if (msg.type === "hello") {
          if (sawHello) throw new Error("second hello");
          const hello = msg as unknown as HelloMsg;
          if (hello.protocol !== "agent-fun/replay/v2") {
            throw new Error(`unsupported protocol ${hello.protocol}`);
          }
          bot.hello = hello;
          bot.cash = BigInt(hello.capital.lamports);
          sawHello = true;
        } else if (msg.type === "batch") {
          if (!sawHello) throw new Error("batch before hello");
          const batch = msg as unknown as BatchMsg;
          if (bot.firstSlot === -1) bot.firstSlot = batch.slot;
          bot.batchesSeen += 1;
          const touched = bot.applyBatch(batch);
          const orders = bot.decide(batch, touched);
          validateOrders(orders, bot.hello!.caps.max_orders_per_batch);
          bot.recordOrders(orders);
          process.stdout.write(JSON.stringify({ type: "reply", seq: batch.seq, orders }) + "\n");
          // Periodic pruning of stale per-mint tracking (keeps memory bounded).
          if (bot.batchesSeen % 1000 === 0) {
            for (const [mint, t] of bot.tracks) {
              if (!bot.positions.has(mint) && batch.slot - t.lastSeenSlot > 6000) {
                bot.tracks.delete(mint);
              }
            }
          }
        } else if (msg.type === "done") {
          const done = msg as unknown as DoneMsg;
          void done;
          sawDone = true;
          break;
        } else {
          throw new Error(`unknown message type ${String(msg.type)}`);
        }
      }
      nl = buffer.indexOf("\n");
    }
    if (sawDone) break;
  }
  if (!sawHello) throw new Error("input ended before hello");
  if (!sawDone) throw new Error("input ended before done");
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
