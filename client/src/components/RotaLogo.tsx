interface RotaLogoProps {
  size?: number;
  className?: string;
}

/**
 * Handcrafted geometric Swiss dispatch monogram:
 * Anchor stem + chamfered outbound rail + terracotta diagonal vector.
 * Reads subtly as both "R" and an outbound logistics/mail route.
 */
export function RotaLogo({ size = 34, className = '' }: RotaLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <rect width="32" height="32" rx="7" fill="#1C1815" />
      <rect
        x="0.5"
        y="0.5"
        width="31"
        height="31"
        rx="6.5"
        stroke="#FAF6F0"
        strokeOpacity="0.14"
      />
      {/* Anchor vertical stem */}
      <path d="M8.5 8H12.5V24H8.5V8Z" fill="#FAF6F0" />
      {/* Outbound dispatch rail with architectural chamfer */}
      <path
        d="M12.5 8H19.4C22.4 8 24.2 9.7 24.2 12.6C24.2 15.4 22.4 17.2 19.4 17.2H12.5V13.9H18.9C19.9 13.9 20.5 13.4 20.5 12.6C20.5 11.8 19.9 11.3 18.9 11.3H12.5V8Z"
        fill="#FAF6F0"
      />
      {/* Signal terracotta outbound leg */}
      <path d="M15.6 17.2H20.1L24.5 24H19.8L15.6 17.2Z" fill="#D95D2B" />
    </svg>
  );
}
