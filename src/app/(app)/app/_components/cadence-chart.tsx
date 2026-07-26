"use client";

/**
 * Publishing cadence — posts published per month.
 *
 * One series, so no legend: the heading names it. The detected changepoint and any
 * buyer-confirmed AI-rollout date are drawn as two visually distinct annotations
 * and never merged, because a cadence changepoint is not evidence of a rollout date.
 */

import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface CadenceDatum {
  readonly label: string;
  readonly posts: number;
  readonly monthStart: string;
}

export interface CadenceChartProps {
  data: readonly CadenceDatum[];
  /** X-axis category of the detected changepoint. Null when the gates failed. */
  changepointLabel: string | null;
  /** X-axis category of the buyer-confirmed rollout. Null until they confirm one. */
  rolloutLabel: string | null;
  height?: number;
}

interface TooltipEntry {
  payload?: CadenceDatum;
}

function CadenceTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: TooltipEntry[];
}) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) return null;

  return (
    <div className="rounded-md border border-border bg-surface px-2.5 py-2 text-xs shadow-pop">
      <p className="font-medium text-foreground">{datum.label}</p>
      <p className="mt-0.5 text-muted-foreground">
        <span className="font-mono font-semibold text-foreground tabular-nums">
          {datum.posts}
        </span>{" "}
        {datum.posts === 1 ? "post" : "posts"} published
      </p>
    </div>
  );
}

export function CadenceChart({
  data,
  changepointLabel,
  rolloutLabel,
  height = 260,
}: CadenceChartProps) {
  // Recharts measures the DOM to size itself, so it is mounted only on the client.
  // Reserving the exact height keeps the panel from jumping on hydration.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const peak = data.reduce((max, item) => Math.max(max, item.posts), 0);

  return (
    <figure className="m-0">
      <div style={{ height }} className="w-full">
        {mounted && data.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={[...data]}
              margin={{ top: 16, right: 8, bottom: 0, left: -18 }}
              barCategoryGap="22%"
            >
              <CartesianGrid
                stroke="var(--chart-grid)"
                strokeDasharray="2 4"
                vertical={false}
              />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={{ stroke: "var(--chart-grid)" }}
                tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                interval="preserveStartEnd"
                minTickGap={16}
              />
              <YAxis
                allowDecimals={false}
                width={44}
                tickLine={false}
                axisLine={false}
                tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                domain={[0, Math.max(peak, 1)]}
              />
              <Tooltip
                content={<CadenceTooltip />}
                cursor={{ fill: "var(--surface-muted)", opacity: 0.7 }}
              />
              {changepointLabel ? (
                <ReferenceLine
                  x={changepointLabel}
                  stroke="var(--chart-5)"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  label={{
                    value: "cadence changepoint",
                    position: "top",
                    fill: "var(--chart-5)",
                    fontSize: 10,
                  }}
                />
              ) : null}
              {rolloutLabel ? (
                <ReferenceLine
                  x={rolloutLabel}
                  stroke="var(--chart-2)"
                  strokeWidth={2}
                  label={{
                    value: "confirmed AI rollout",
                    position: "top",
                    fill: "var(--chart-2)",
                    fontSize: 10,
                  }}
                />
              ) : null}
              <Bar
                dataKey="posts"
                name="Posts published"
                fill="var(--chart-1)"
                radius={[3, 3, 0, 0]}
                maxBarSize={30}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div
            aria-hidden="true"
            className="size-full animate-pulse rounded-md bg-surface-muted"
          />
        )}
      </div>

      <details className="mt-3 text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground">
          Show the underlying numbers
        </summary>
        <div className="mt-2 max-h-56 overflow-auto overscroll-contain rounded-md border border-border">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Posts published per month</caption>
            <thead className="sticky top-0 bg-surface-muted">
              <tr>
                <th scope="col" className="px-3 py-1.5 font-medium">
                  Month
                </th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">
                  Posts
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.map((item) => (
                <tr key={item.monthStart}>
                  <td className="px-3 py-1.5">{item.label}</td>
                  <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                    {item.posts}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
