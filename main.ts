import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const SLEEVE_BAR = 34;
const EXIT_BAR = 1308;
const BUY_BPS = 60;
const SELL_BPS = 120;
const RESERVE_DOLLARS = 42n;
const SLEEVE_QQQX_DOLLARS = 331n;
const SLEEVE_SPYX_DOLLARS = 332n;
const SCALP_DOLLARS = 54n;
const PACER_DOLLARS = 6n;
const MOMENTUM_BARS = 15;
const MOMENTUM_MIN_BPS = 29n;
const TAKE_PROFIT_BPS = 95n;
const STOP_LOSS_BPS = -65n;
const SCALP_MAX_HOLD = 78;
const SCALP_COOLDOWN = 20;
const PACER_START_BAR = 120;
const PACER_FLIP_BARS = 45;
const PACER_FILLED_TARGET = 26;

interface Leg {
  symbol: string;
  qty: bigint;
  entryPrice: bigint;
  entryBar: number;
  pending: boolean;
}

interface Pending {
  legName: string;
  side: 'buy' | 'sell';
  decidedBar: number;
}

function freshLeg(symbol: string): Leg {
  return { symbol, qty: 0n, entryPrice: 0n, entryBar: -1, pending: false };
}

const legs: Record<string, Leg> = {
  sleeveQ: freshLeg('QQQX'),
  sleeveS: freshLeg('SPYX'),
  scalp: freshLeg(''),
  pacer: freshLeg('SPYX'),
};
const pending = new Map<string, Pending>();
const closes = new Map<string, bigint[]>();
for (const symbol of SYMBOLS) closes.set(symbol, []);

let filledTrades = 0;
let scalpCooldownUntil = 0;
let pacerNextBar = PACER_START_BAR;
let lastSeq = -1;

function unit(state: BarsState): bigint {
  return 10n ** BigInt(state.hello.capital.quote_scale);
}

function dollars(state: BarsState, amount: bigint): bigint {
  return amount * unit(state);
}

function recordCloses(batch: Batch): void {
  for (const bar of batch.bars) {
    const history = closes.get(bar.symbol);
    if (history !== undefined) history.push(BigInt(bar.c));
  }
}

function momentumBps(symbol: string): bigint | null {
  const history = closes.get(symbol);
  if (history === undefined || history.length <= MOMENTUM_BARS) return null;
  const now = history[history.length - 1]!;
  const then = history[history.length - 1 - MOMENTUM_BARS]!;
  if (then <= 0n) return null;
  return (now * 10000n) / then - 10000n;
}

function gainBps(state: BarsState, leg: Leg): bigint | null {
  const close = state.close(leg.symbol);
  if (close === null || leg.entryPrice <= 0n) return null;
  return (close * 10000n) / leg.entryPrice - 10000n;
}

function applyFills(batch: Batch, bar: number): void {
  for (const fill of batch.fills) {
    if (fill.status === 'filled') filledTrades += 1;
    const order = pending.get(fill.client_id);
    if (order === undefined) continue;
    pending.delete(fill.client_id);
    const leg = legs[order.legName]!;
    leg.pending = false;
    if (fill.status === 'filled' && order.side === 'buy') {
      leg.symbol = fill.symbol;
      leg.qty = BigInt(fill.qty);
      leg.entryPrice = BigInt(fill.price);
      leg.entryBar = order.decidedBar;
      if (order.legName === 'pacer') pacerNextBar = order.decidedBar + PACER_FLIP_BARS;
    } else if (fill.status === 'filled' && order.side === 'sell') {
      leg.qty = 0n;
      leg.entryPrice = 0n;
      leg.entryBar = -1;
      if (order.legName === 'scalp') scalpCooldownUntil = order.decidedBar + SCALP_COOLDOWN;
      if (order.legName === 'pacer') pacerNextBar = order.decidedBar + PACER_FLIP_BARS;
    } else if (order.legName === 'pacer') {
      pacerNextBar = bar;
    }
  }
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (batch.seq === lastSeq) return [];
    lastSeq = batch.seq;
    const bar = batch.seq - state.warmupBars;
    recordCloses(batch);
    applyFills(batch, bar);
    if (state.warmingUp || bar < 0) return [];

    const orders: OrderInput[] = [];
    let allocatedCash = 0n;
    const allocatedWeight = new Map<string, bigint>();

    const placeBuy = (legName: string, symbol: string, targetDollars: bigint, keepReserve: boolean): boolean => {
      const leg = legs[legName]!;
      if (leg.qty > 0n || leg.pending) return false;
      const room = state.weightRoom(symbol) - (allocatedWeight.get(symbol) ?? 0n);
      const reserve = keepReserve ? dollars(state, RESERVE_DOLLARS) : 0n;
      const cashRoom = state.cash - allocatedCash - reserve;
      let amount = dollars(state, targetDollars);
      if (amount > room) amount = room;
      if (amount > cashRoom) amount = cashRoom;
      if (amount < dollars(state, PACER_DOLLARS)) return false;
      const clientId = `${legName}-b${bar}`;
      leg.symbol = symbol;
      leg.pending = true;
      pending.set(clientId, { legName, side: 'buy', decidedBar: bar });
      allocatedCash += amount;
      allocatedWeight.set(symbol, (allocatedWeight.get(symbol) ?? 0n) + amount);
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: amount,
        max_slippage_bps: BUY_BPS,
        client_id: clientId,
      });
      return true;
    };

    const placeSell = (legName: string): boolean => {
      const leg = legs[legName]!;
      if (leg.qty <= 0n || leg.pending) return false;
      const clientId = `${legName}-s${bar}`;
      leg.pending = true;
      pending.set(clientId, { legName, side: 'sell', decidedBar: bar });
      orders.push({
        side: 'sell',
        symbol: leg.symbol,
        qty: leg.qty,
        max_slippage_bps: SELL_BPS,
        client_id: clientId,
      });
      return true;
    };

    if (bar >= EXIT_BAR) {
      placeSell('scalp');
      placeSell('pacer');
      placeSell('sleeveQ');
      placeSell('sleeveS');
      return orders;
    }

    if (bar >= SLEEVE_BAR) {
      placeBuy('sleeveQ', 'QQQX', SLEEVE_QQQX_DOLLARS, true);
      placeBuy('sleeveS', 'SPYX', SLEEVE_SPYX_DOLLARS, true);
    }

    const scalp = legs.scalp!;
    if (scalp.qty > 0n && !scalp.pending) {
      const gain = gainBps(state, scalp);
      const heldBars = bar - scalp.entryBar;
      if (
        gain !== null &&
        (gain >= TAKE_PROFIT_BPS || gain <= STOP_LOSS_BPS || heldBars >= SCALP_MAX_HOLD)
      ) {
        placeSell('scalp');
      }
    } else if (
      scalp.qty === 0n &&
      !scalp.pending &&
      bar >= SLEEVE_BAR &&
      bar >= scalpCooldownUntil &&
      bar + 1 < EXIT_BAR
    ) {
      let bestSymbol = '';
      let bestMomentum = MOMENTUM_MIN_BPS;
      for (const symbol of SYMBOLS) {
        const momentum = momentumBps(symbol);
        if (momentum !== null && momentum > bestMomentum) {
          bestMomentum = momentum;
          bestSymbol = symbol;
        }
      }
      if (bestSymbol !== '') placeBuy('scalp', bestSymbol, SCALP_DOLLARS, true);
    }

    if (bar >= pacerNextBar && filledTrades < PACER_FILLED_TARGET) {
      if (legs.pacer!.qty > 0n) placeSell('pacer');
      else placeBuy('pacer', 'SPYX', PACER_DOLLARS, false);
    }

    return orders;
  },
});
