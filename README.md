# stocks-race-24h-b197

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b197/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b197/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

A long-only stocks race bot over NVDAX, QQQX, SPYX and TSLAX. A core
sleeve holds QQQX and SPYX from bar 34 until bar 1308, a small scalp leg
buys the strongest 15-bar momentum name above the threshold with fixed
take-profit, stop-loss, maximum-hold and cooldown rules, and a tiny SPYX
pacer flips on a fixed cadence until the filled-trade target is reached.
A separate cash reserve is kept aside from the sleeve and scalp sizing,
buys are capped by the remaining weight room, and every leg exits with
its full held quantity. Orders carry explicit client ids keyed by leg
and bar, fills are matched by those ids, and rejected orders are retried
on the next bar while their leg condition still holds.
