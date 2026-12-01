// YurRouter Fase A (item 8) — bar chart "Trafik per jam".
//
// Request per jam, 24 jam terakhir — datanya sama dengan UsageChart
// periode 24h (getChartData("24h") sudah mengembalikan 24 bucket per
// jam {label, tokens, cost, requests}); di sini hanya divisualkan
// sebagai bar, bukan area. Jam tersibuk ditandai biru, sisanya mint.

"use client";

import { useState, useEffect, useCallback } from "react";
import PropTypes from "prop-types";
import {
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import Card from "@/shared/components/Card";

const BAR_COLOR = "#7ED3A6";
const PEAK_COLOR = "#2F6BFF";

export default function HourlyTrafficChart() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/usage/chart?period=24h");
      if (res.ok) {
        const json = await res.json();
        setData(Array.isArray(json) ? json : []);
      }
    } catch (e) {
      console.error("Failed to fetch hourly traffic data:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const total = data.reduce((sum, d) => sum + (d.requests || 0), 0);
  const peak = data.reduce((best, d) => ((d.requests || 0) > (best.requests || 0) ? d : best), { requests: 0, label: "—" });
  const hasData = total > 0;

  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      <div>
        <h3 className="text-sm font-semibold text-text-main">Trafik per jam</h3>
        <p className="text-xs text-text-muted">Request per jam, 24 jam terakhir</p>
      </div>

      {loading ? (
        <div className="h-48 flex items-center justify-center text-text-muted text-sm">Loading...</div>
      ) : !hasData ? (
        <div className="h-48 flex items-center justify-center text-text-muted text-sm">Belum ada request 24 jam terakhir</div>
      ) : (
        <>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.1} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
                tickLine={false}
                axisLine={false}
                interval={2}
              />
              <YAxis
                tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
                tickLine={false}
                axisLine={false}
                width={40}
                allowDecimals={false}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "var(--color-bg)",
                  border: "1px solid var(--color-border)",
                  borderRadius: "8px",
                  fontSize: "12px",
                }}
                formatter={(value) => [String(value || 0), "Request"]}
                labelFormatter={(label) => `Jam ${label}`}
              />
              <Bar dataKey="requests" radius={[4, 4, 0, 0]}>
                {data.map((d, i) => (
                  <Cell key={i} fill={d.requests === peak.requests && peak.requests > 0 ? PEAK_COLOR : BAR_COLOR} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          <p className="text-xs text-text-muted">
            Total 24 jam: <b className="text-text-main">{total}</b> request
            {peak.requests > 0 && (
              <> · tersibuk jam <b className="text-text-main">{peak.label}</b> ({peak.requests} request)</>
            )}
          </p>
        </>
      )}
    </Card>
  );
}

HourlyTrafficChart.propTypes = {};
