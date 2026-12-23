interface VeilMarkProps {
  size?: 'sm' | 'md';
  statusColor?: string;
}

export function VeilMark({ size = 'sm', statusColor = '#10B981' }: VeilMarkProps) {
  const iconDim = size === 'sm' ? 22 : 26;
  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <svg
        width={iconDim}
        height={iconDim}
        viewBox="0 0 32 32"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          x="1"
          y="1"
          width="30"
          height="30"
          rx="7"
          fill="#111317"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1"
        />
        <line
          x1="12.5"
          y1="9.5"
          x2="19.5"
          y2="9.5"
          stroke="#7E8694"
          strokeOpacity="0.6"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path
          d="M8.75 9.75L16 23.25L23.25 9.75"
          stroke="#F2F4F7"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="14" r="1.75" fill={statusColor} />
      </svg>
      <span
        className={
          size === 'sm'
            ? 'text-[13px] font-semibold tracking-[0.18em] text-ink-primary'
            : 'text-[15px] font-semibold tracking-[0.2em] text-ink-primary'
        }
      >
        VEIL
      </span>
    </div>
  );
}
