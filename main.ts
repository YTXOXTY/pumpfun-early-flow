// pump-early-flow: a launch-tape bot for the agent-fun/replay/v2 pump.fun replay.
//
// Idea, from the dev window's own data: most pump.fun coins spike early and
// then rug, so the edge is not in holding runners but in buying only launches
// whose opening tape already shows real crowd demand, and taking profit
// fast. On the dev window, coins whose first 10 slots show at least 6
// distinct non-creator buyers and more than 1 SOL of net buying, with the
// price already at least 5% above the create price, keep rising a little
// more often than not (57% of round trips win). The exit that the dev sweep
// favoured is asymmetric: take profit at +5% over cost, but give losers a
// wide -40% stop and up to 200 slots, because the crowd that piled in at
// launch usually gives a second exit near cost, while a tight stop sells
// the bottom of the first shakeout. A creator sell exits at once. One buy
// per coin, at most 5 open, so the bankroll is never concentrated.
//
// Deterministic by construction: no clock, no environment, no randomness;
// iteration only over insertion-ordered maps fed by the batch stream.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

// ---------------------------------------------------------------- parameters
// Chosen by sweeping ~40 variants on the dev window with the kit's grader:
// the whole neighbourhood (take-profit 3-8%, stop 20-60%, stake 0.03-0.30)
// is positive on dev, and these values sit in the middle of that plateau.

export const PARAMS = {
  // Entry: the opening tape window (slots) and the crowd filter inside it.
  flowWindow: 10,
  minAge: 0,
  maxAge: 10,
  minTrades: 3,
  minBuyers: 6,
  minNetSol: 1,
  minRunupBps: 10500, // price now at least 1.05x the create price
  maxRunupBps: 100000, // ...and at most 10x it (already ran away)
  skipDevSold: true,
  maxDevBuySol: 2.5, // creator's own buy in the create slot, at most
  minRealSol: 1, // real SOL reserve at entry, at least (so the 1% size cap still allows a 0.01 SOL buy)
  maxRealSol: 30,
  // Sizing.
  stakeSol: 0.3,
  minBuySol: 0.01,
  buySlipBps: 10000,
  // Exits (bps against cost, fees included).
  tpBps: 500, // take profit at +5%
  slBps: 4000, // stop loss at -40%
  trailArmBps: 1500, // trailing stop arms once up 15%
  trailBps: 1000, // ...then exits on a 10% fall from the best value
  maxHold: 200, // exit after holding this many slots
  staleSlots: 1000000, // exit when no trade hit the coin for this long (off)
  exitOnDevSell: true,
};

const BPS = 10000n;
const FEE_BPS = 125n; // protocol 95 + creator 30 bps taken on every curve trade
const LAMPORTS = 1e9;

// ---------------------------------------------------------------- tape

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  tape: Tick[];
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  lastTradeSlot: number;
  done: boolean; // never buy again (exited, filtered out for good, completed)
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  bestValue: bigint;
}

/** What selling `tokens` against (vq, vt) pays after the 1.25% curve fee. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const out = (tokens * vq) / (vt + tokens);
  return out - (out * FEE_BPS + BPS - 1n) / BPS;
}

/** Price now over the create price, in bps (cross-multiplied, no floats). */
function runupBps(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint): bigint {
  if (vq0 <= 0n || vt <= 0n || vt0 <= 0n) return 0n;
  return (vq * vt0 * BPS) / (vt * vq0);
}

export function createBot(p = PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell already in flight. */
  const selling = new Set<Pubkey>();

  const stake = BigInt(Math.round(p.stakeSol * LAMPORTS));
  const minBuy = BigInt(Math.round(p.minBuySol * LAMPORTS));
  const minReal = BigInt(Math.round(p.minRealSol * LAMPORTS));
  const maxReal = BigInt(Math.round(p.maxRealSol * LAMPORTS));
  const maxDevBuy = BigInt(Math.round(p.maxDevBuySol * LAMPORTS));

  /** Net bought-minus-sold lamports and distinct non-creator buyers over the last flowWindow slots. */
  function flow(c: Coin, now: number): { net: bigint; buyers: number } {
    const from = now - p.flowWindow;
    let cut = 0;
    while (cut < c.tape.length && c.tape[cut]!.slot <= from) cut++;
    if (cut > 0) c.tape.splice(0, cut);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.tape) {
      if (t.buy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else {
        net -= t.sol;
      }
    }
    return { net, buyers: buyers.size };
  }

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          tape: [],
          devBuy: 0n,
          devSold: false,
          trades: 0,
          lastTradeSlot: e.slot,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.tape.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
        if (e.is_buy) {
          if (e.user === c.creator && e.slot === c.createSlot) c.devBuy += sol;
        } else if (e.user === c.creator) {
          c.devSold = true;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Fills: track tx fees paid per position, open held records on buy fills,
      // drop records the harness closed itself (client_id starting with '_').
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (h !== undefined && f.status !== 'rejected') h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), bestValue: 0n });
        }
      }
      for (const mint of [...selling]) {
        let stillOut = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') {
            stillOut = true;
            break;
          }
        }
        if (!stillOut) selling.delete(mint);
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint)) {
          let buyOut = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'buy') {
              buyOut = true;
              break;
            }
          }
          if (!buyOut) held.delete(mint);
        }
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, bestValue: 0n };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          mk = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.bestValue) h.bestValue = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(p.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(p.slBps))) exit = true;
          if (
            h.bestValue * BPS >= basis * (BPS + BigInt(p.trailArmBps)) &&
            value * BPS <= h.bestValue * (BPS - BigInt(p.trailBps))
          ) {
            exit = true;
          }
        }
        if (state.slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined) {
          if (p.exitOnDevSell && c.devSold) exit = true;
          if (state.slot - c.lastTradeSlot >= p.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries: one buy per coin that passes the crowd filter.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        if (age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (age < p.minAge) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.trades < p.minTrades) continue;
        const rq = curve.real_quote_reserves;
        if (rq < minReal || rq > maxReal) continue;
        if (c.devSold && p.skipDevSold) {
          c.done = true;
          continue;
        }
        if (c.devBuy > maxDevBuy) {
          c.done = true;
          continue;
        }
        const fl = flow(c, state.slot);
        if (fl.buyers < p.minBuyers) continue;
        if (fl.net < BigInt(Math.round(p.minNetSol * LAMPORTS))) continue;
        const runup = runupBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.vq0, c.vt0);
        if (runup < BigInt(p.minRunupBps) || runup > BigInt(p.maxRunupBps)) continue;
        const sizeCap = state.maxBuyLamports(c.mint);
        let amount = stake < sizeCap ? stake : sizeCap;
        if (amount > free - tx) amount = free - tx;
        if (amount < minBuy) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        open += 1;
        c.done = true; // one buy per coin, decided once
      }
      return orders;
    },
  };
}

await runBot(createBot());
