import Svg, { Circle, Text as SvgText } from 'react-native-svg';
import { colors } from '../theme';

// Ring gauge for the soil moisture index (0 = dry air, 100 = water). The arc covers `value` of 100.
// Red at or below `dangerAt`, orange at or below `waterAt` (the pump waters), blue above.
export default function MoistureGauge({ value, waterAt = 70, dangerAt = 25, size = 128 }) {
  const stroke = 12;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const known = typeof value === 'number';
  const arc = known ? (Math.min(100, Math.max(0, value)) / 100) * circumference : 0;
  const color = !known ? colors.muted : value <= dangerAt ? colors.crit : value <= waterAt ? colors.warn : colors.water;
  const c = size / 2;

  return (
    <Svg width={size} height={size}>
      <Circle cx={c} cy={c} r={r} stroke={colors.track} strokeWidth={stroke} fill="none" />
      <Circle
        cx={c}
        cy={c}
        r={r}
        stroke={color}
        strokeWidth={stroke}
        fill="none"
        strokeLinecap="round"
        strokeDasharray={`${arc} ${circumference}`}
        transform={`rotate(-90 ${c} ${c})`}
      />
      <SvgText x={c} y={c + 4} textAnchor="middle" fontSize={28} fontWeight="700" fill={colors.fg}>
        {known ? String(Math.round(value)) : '--'}
      </SvgText>
      <SvgText x={c} y={c + 24} textAnchor="middle" fontSize={11} fill={colors.muted}>
        {`waters at ${waterAt}`}
      </SvgText>
    </Svg>
  );
}
