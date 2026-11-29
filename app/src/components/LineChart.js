import { useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { colors } from '../theme';
import { ms } from '../utils/format';

const PAD = { left: 36, right: 10, top: 10, bottom: 24 };

// Time-series line.
//   band       shades a good range, e.g. [60, 70]
//   threshold  { value, color }: one solid line, e.g. the soil index where the pump waters
//   spans      [[t0, t1], ...]: shaded periods, e.g. when the grow light was on
//   markers    events drawn as dots on the bottom (waterings)
// Readings without a value (sensor not read) are skipped.
export default function LineChart({
  points,
  valueKey,
  color,
  yMin,
  yMax,
  yTicks,
  band,
  threshold,
  spans = [],
  markers = [],
  formatX,
  formatY = String,
  height = 180,
}) {
  const [width, setWidth] = useState(0);
  const pts = points.filter((p) => typeof p[valueKey] === 'number').map((p) => ({ t: ms(p.t), v: p[valueKey] }));
  if (pts.length < 2) {
    return (
      <View style={{ height: 60, justifyContent: 'center' }}>
        <Text style={{ fontSize: 13, color: colors.muted }}>Not enough readings yet.</Text>
      </View>
    );
  }
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const plotRight = width - PAD.right;
  const plotBottom = height - PAD.bottom;

  const x = (t) => PAD.left + ((t - t0) / (t1 - t0)) * (plotRight - PAD.left);
  const y = (v) => PAD.top + (1 - (Math.min(yMax, Math.max(yMin, v)) - yMin) / (yMax - yMin)) * (plotBottom - PAD.top);

  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  const xTicks = [t0, (t0 + t1) / 2, t1];
  const anchors = ['start', 'middle', 'end'];
  const inRange = (t) => t >= t0 && t <= t1;

  return (
    <View style={{ height }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && (
        <Svg width={width} height={height}>
          {band && (
            <Rect
              x={PAD.left}
              y={y(band[1])}
              width={plotRight - PAD.left}
              height={y(band[0]) - y(band[1])}
              fill={colors.leafSoft}
            />
          )}
          {spans.map(([a, b]) => {
            const s = Math.max(t0, ms(a));
            const e = Math.min(t1, ms(b));
            if (e <= s) return null;
            return (
              <Rect
                key={`${s}`}
                x={x(s)}
                y={PAD.top}
                width={Math.max(1, x(e) - x(s))}
                height={plotBottom - PAD.top}
                fill={colors.leafSoft}
              />
            );
          })}
          {yTicks.map((v) => (
            <G key={v}>
              <Line x1={PAD.left} x2={plotRight} y1={y(v)} y2={y(v)} stroke={colors.line} strokeDasharray="3 4" />
              <SvgText x={PAD.left - 6} y={y(v) + 4} fontSize={10} fill={colors.muted} textAnchor="end">
                {formatY(v)}
              </SvgText>
            </G>
          ))}
          {threshold && (
            <Line
              x1={PAD.left}
              x2={plotRight}
              y1={y(threshold.value)}
              y2={y(threshold.value)}
              stroke={threshold.color || colors.warn}
              strokeWidth={1.5}
            />
          )}
          {xTicks.map((t, i) => (
            <SvgText key={i} x={x(t)} y={height - 6} fontSize={10} fill={colors.muted} textAnchor={anchors[i]}>
              {formatX(t)}
            </SvgText>
          ))}
          {markers
            .map((m) => ms(m.t))
            .filter(inRange)
            .map((t) => (
              <G key={t}>
                <Line x1={x(t)} x2={x(t)} y1={PAD.top} y2={plotBottom} stroke={colors.water} strokeOpacity={0.25} />
                <Circle cx={x(t)} cy={plotBottom - 4} r={3.5} fill={colors.water} />
              </G>
            ))}
          <Path d={d} stroke={color} strokeWidth={2.2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          <Circle cx={x(last.t)} cy={y(last.v)} r={4.5} fill={color} />
        </Svg>
      )}
    </View>
  );
}
