import React from 'react';
import { RectangleButtons } from '@designcodeio/threeui';
import '@designcodeio/threeui/style.css';

/**
 * Wraps ThreeUI's exact RectangleButtons (lumen-cta-ghost) with responsive layout framing.
 */
export function LumenButton({
  children,
  label,
  surface = 'framed',
  fullWidth = false,
  compact = false,
  ring = true,
  hue = 0,
  saturation = 1.0,
  brightness = 1.0,
  type = 'button',
  disabled = false,
  onClick,
  className = '',
  style,
}) {
  const mode = surface === 'light' ? 'light' : 'dark';
  const frameClasses = [
    'shader-frame',
    surface === 'dark' ? 'shader-frame--bare' : '',
    surface === 'light' ? 'shader-frame--light' : '',
    fullWidth ? 'shader-frame--full' : '',
    compact ? 'shader-frame--compact' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={frameClasses} style={style}>
      <RectangleButtons
        variant="lumen-cta-ghost"
        mode={mode}
        hue={hue}
        saturation={saturation}
        brightness={brightness}
        label={children ?? label}
        ring={ring}
        type={type}
        disabled={disabled}
        onClick={onClick}
      />
    </div>
  );
}
