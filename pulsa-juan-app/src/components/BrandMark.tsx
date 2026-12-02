import { BRAND_MARK_PATH, BRAND_MARK_VIEWBOX } from 'pulsa-juan-common';
import React from 'react';
import Svg, { Path } from 'react-native-svg';

/** Murah Kuota logo mark (the tag with signal bars), drawn in one colour at `size` points square. */
export function BrandMark({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox={BRAND_MARK_VIEWBOX} accessibilityLabel="Logo Murah Kuota">
      <Path d={BRAND_MARK_PATH} fill={color} fillRule="evenodd" />
    </Svg>
  );
}
