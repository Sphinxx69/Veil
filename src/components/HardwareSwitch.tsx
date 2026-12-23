import { motion } from 'framer-motion';

interface HardwareSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  accent?: 'emerald' | 'amber';
  ariaLabel: string;
}

export function HardwareSwitch({
  checked,
  onChange,
  disabled = false,
  size = 'sm',
  accent = 'emerald',
  ariaLabel,
}: HardwareSwitchProps) {
  const isMd = size === 'md';
  const trackW = isMd ? 44 : 34;
  const trackH = isMd ? 24 : 18;
  const knobSize = isMd ? 18 : 12;
  const travel = trackW - knobSize - 6;

  const activeBg = accent === 'amber' ? '#F59E0B' : '#10B981';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      style={{
        width: trackW,
        height: trackH,
        backgroundColor: checked ? activeBg : '#1A1D24',
        borderColor: checked ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.09)',
      }}
      className={`relative inline-flex shrink-0 items-center rounded-full border p-[2px] transition-colors duration-150 ${
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'
      }`}
    >
      <motion.span
        initial={false}
        animate={{ x: checked ? travel : 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
        style={{
          width: knobSize,
          height: knobSize,
          backgroundColor: checked ? '#090A0C' : '#64748B',
        }}
        className="block rounded-full shadow-sm"
      />
    </button>
  );
}
