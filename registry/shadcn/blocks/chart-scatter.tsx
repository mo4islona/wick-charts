"use client"

import { useEffect, useState } from "react"

import {
  type ChartTheme,
  Crosshair,
  Legend,
  type ScatterPoint,
  ScatterSeries,
  TimeAxis,
  Tooltip,
  YAxis,
  resolveCandlestickBodyColor,
} from "@wick-charts/react"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { WickChart } from "@/components/ui/wick-chart"

const WINDOW_MS = 120_000
const TICK_MS = 1000
const SPREAD = 0.04
// A fixed scale, so the markers keep their size as the window moves.
const MAX_SIZE = 2
const scatterOptions = { maxSize: MAX_SIZE, radius: { min: 3, max: 12 } }

interface Tape {
  /** The end of the window: every trade is earlier. */
  time: number
  mid: number
  buys: ScatterPoint[]
  sells: ScatterPoint[]
}

// Buys take the theme's "up" color and sells its "down" color.
function sideColors(theme: ChartTheme): ChartTheme {
  return {
    ...theme,
    seriesColors: [
      resolveCandlestickBodyColor(theme.candlestick.up.body),
      resolveCandlestickBodyColor(theme.candlestick.down.body),
    ],
  }
}

// Seeded, so the server render and the browser start from the same values.
function seededRandom(seed: number): () => number {
  let state = seed

  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296

    return state / 4_294_967_296
  }
}

const round = (value: number) => Math.round(value * 100) / 100

// Demo feed: replace with your own fills, one point per trade.
function fills(
  from: number,
  price: number,
  random: () => number
): ScatterPoint[] {
  const count = Math.floor(random() * 3)
  const trades = Array.from({ length: count }, () => ({
    time: from + Math.floor(random() * TICK_MS),
    value: round(price + (random() - 0.5) * SPREAD),
    size: round(0.05 + random() ** 3 * (MAX_SIZE - 0.05)),
  }))

  return trades.sort((a, b) => a.time - b.time)
}

// One second of trades, from the end of the window on.
function nextTape(tape: Tape, random: () => number): Tape {
  const mid = tape.mid + (random() - 0.5) * 0.12

  return {
    time: tape.time + TICK_MS,
    mid,
    buys: [...tape.buys, ...fills(tape.time, mid + SPREAD, random)],
    sells: [...tape.sells, ...fills(tape.time, mid - SPREAD, random)],
  }
}

// The same array when no trade is older than `from`.
function since(trades: ScatterPoint[], from: number): ScatterPoint[] {
  const first = trades.findIndex((trade) => trade.time >= from)
  if (first === 0) return trades
  if (first === -1) return []

  return trades.slice(first)
}

// Steps up to `now`, so a timer that a background tab held back catches up.
function advance(
  tape: Tape,
  now: number,
  random: () => number = Math.random
): Tape {
  const from = now - WINDOW_MS
  // Seconds older than the window would not show: skip them.
  let next = { ...tape, time: Math.max(tape.time, from) }

  while (next.time + TICK_MS <= now) {
    next = nextTape(next, random)
  }

  return {
    ...next,
    buys: since(next.buys, from),
    sells: since(next.sells, from),
  }
}

function seedTape(): Tape {
  const now = Date.now()
  const empty: Tape = { time: now - WINDOW_MS, mid: 100, buys: [], sells: [] }

  return advance(empty, now, seededRandom(7))
}

export function ChartScatter() {
  const [tape, setTape] = useState(seedTape)

  useEffect(() => {
    const timer = setInterval(() => {
      setTape((previous) => advance(previous, Date.now()))
    }, TICK_MS)

    return () => clearInterval(timer)
  }, [])

  return (
    <Card>
      <CardHeader>
        <CardTitle>Trades</CardTitle>
        <CardDescription>Sized by quantity, last 2 minutes</CardDescription>
      </CardHeader>
      <CardContent>
        <WickChart className="aspect-auto h-[280px]" theme={sideColors}>
          <ScatterSeries
            data={{ label: "Buys", data: tape.buys }}
            options={scatterOptions}
          />
          <ScatterSeries
            data={{ label: "Sells", data: tape.sells }}
            options={scatterOptions}
          />
          <YAxis />
          <TimeAxis />
          <Crosshair />
          <Tooltip />
          <Legend />
        </WickChart>
      </CardContent>
    </Card>
  )
}
