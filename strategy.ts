// Launch sniper with a rug filter for agent-fun/replay/v2 (pump.fun bonding curves).
//
// What the dev window's own tape (1222 coins, 6h) says: a launch's first slots
// decide it. Most coins spike in slots 0-2 and then flatline or bleed, so a bot
// that buys late pays the top and the 2.5% round-trip fees on top. The surviving
// edge is small and fast: buy a launch in its first 3 slots, but only when the
// opening tape is clean — the creator has not sold, the creator's own buy is
// small, and at most 3 distinct wallets bought in first (a launch bundled by
// many wallets is usually the creator's cluster waiting to dump) — then exit
// fast: take profit at +25%, cut at -8%, never hold past 15 slots, leave at once
// when the creator sells. No clock, no randomness, no I/O: a pure function of
// the hello and the batches, so the two grading runs agree byte for byte.
//
// hello: the run's seed, capital and caps arrive once before the first batch.
// batch: each slot's events, marks and fills arrive; the bot answers with orders.
// orders: buys and sells sent back in one reply per batch, within the caps.
// slot: every decision is keyed off slot numbers, never wall time.

import {
  BPS,
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from "./vendor/makefun-bot.ts";

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for (also the guardrail round-trip floor). */
  minBuyLamports: bigint;
  /** Real SOL reserve at decision time must be at least this. */
  minRealSolLamports: bigint;
  /** Creator's own buys must be at most this (an extreme dev position is a dump waiting). */
  maxDevBuyLamports: bigint;
  /** Trades seen on the coin before entry, at least. */
  minTrades: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Distinct non-creator buyers seen before entry, at most: a launch bundled by
      many wallets in its first slots is often a creator cluster waiting to dump. */
  maxBuyers: number;
  /** Price now over the create price, in bps, at least (momentum confirmation). */
  minRunupBps: bigint;
  /** Skip the coin when the creator has sold before entry. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Arm the trailing stop once the position is worth this much over its cost (bps). */
  trailArmBps: bigint;
  /** Once armed, exit on a fall of this much from the best value (bps). */
  trailBps: bigint;
  /** Exit at once when the position is worth this much over its cost (bps). */
  hardTpBps: bigint;
  /** Exit at once when the position is worth this much under its cost (bps). */
  hardSlBps: bigint;
  /** Exit after holding this many slots. */
  maxHoldSlots: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  stakeLamports: 100_000_000n,
  minBuyLamports: 10_000_000n,
  minRealSolLamports: 300_000_000n,
  maxDevBuyLamports: 2_500_000_000n,
  minTrades: 0,
  minBuyers: 0,
  maxBuyers: 3,
  minRunupBps: 0n,
  skipDevSold: true,
  buySlippageBps: 10_000,
  trailArmBps: 1_000_000n,
  trailBps: 1_000n,
  hardTpBps: 2_500n,
  hardSlBps: 800n,
  maxHoldSlots: 15,
  exitOnDevSell: true,
  staleSlots: 1_000_000,
};

const FEE_BPS = 125n;

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  lastTradeSlot: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === "buy") return true;
    }
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === "sell") return true;
    }
    return false;
  }

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === "CreateEvent") {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          devSold: false,
          trades: 0,
          buyers: new Set<Pubkey>(),
          bought: 0n,
          soldByOthers: 0n,
          lastTradeSlot: e.slot,
          done: false,
          complete: false,
        });
      } else if (e.event === "TradeEvent") {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev) c.devBuy += sol;
          else c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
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
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, {
          vq: BigInt(m.virtual_quote_reserves),
          vt: BigInt(m.virtual_token_reserves),
        });
      }

      // Fold fills in: track tx fees paid per held coin, open/close held records.
      for (const f of batch.fills) {
        if (f.client_id.startsWith("_")) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== "rejected" && h !== undefined) {
          h.txPaid += BigInt(f.tx_fee_lamports);
        }
        if (f.side === "buy" && f.status === "filled" && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
          });
        }
      }
      for (const mint of [...selling]) {
        if (!hasPendingSell(state, mint)) selling.delete(mint);
      }
      for (const mint of [...held.keys()]) {
        if (
          !state.positions.has(mint) &&
          !selling.has(mint) &&
          !hasPendingBuy(state, mint)
        ) {
          held.delete(mint);
        }
      }

      // Exits first: cut losers fast, bank winners fast, never overstay.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (basis <= 0n) continue;
        if (value > h.best) h.best = value;
        let exit = false;
        // Hard take-profit: a runner that has doubled off its cost is banked.
        if (value * BPS >= basis * (BPS + P.hardTpBps)) exit = true;
        // Hard stop: a loser is cut before it can eat the book.
        if (value * BPS <= basis * (BPS - P.hardSlBps)) exit = true;
        // Trailing stop: once armed, give back at most trailBps from the best.
        if (
          h.best * BPS >= basis * (BPS + P.trailArmBps) &&
          value * BPS <= h.best * (BPS - P.trailBps)
        ) {
          exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHoldSlots) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({
          side: "sell",
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 10_000,
        });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries: only young launches whose opening tape is clean.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        if (age < P.minAge) continue;
        if (age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && P.skipDevSold) {
          c.done = true;
          continue;
        }
        // Rug filter: small creator buy, few early buyers, no creator sell,
        // net flow positive, real reserves in a sane window.
        const rq = curve.real_quote_reserves;
        if (rq < P.minRealSolLamports) continue;
        if (c.devBuy > P.maxDevBuyLamports) continue;
        if (c.trades < P.minTrades) continue;
        if (c.buyers.size < P.minBuyers) continue;
        if (c.buyers.size > P.maxBuyers) continue;
        if (c.bought <= c.soldByOthers) continue;
        // Momentum confirmation: price already up off the create price.
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (vt <= 0n || c.vt0 <= 0n) continue;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        if (runup < BPS + P.minRunupBps) continue;
        // Size: the stake, capped at 1% of the real reserve, at least the floor.
        const maxBuy = state.maxBuyLamports(c.mint);
        let amount = P.stakeLamports < maxBuy ? P.stakeLamports : maxBuy;
        if (amount < P.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({
          side: "buy",
          mint: c.mint,
          quote_lamports: amount,
          max_slippage_bps: P.buySlippageBps,
        });
        free -= amount + tx;
        open += 1;
        c.done = true;
      }
      return orders;
    },
  };
}
