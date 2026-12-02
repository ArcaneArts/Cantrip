export function CantripLoading({
  label = "Loading Cantrip…",
  showLabel = false,
}: {
  label?: string;
  showLabel?: boolean;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className="grid min-h-0 min-w-0 w-full flex-1 place-items-center p-6"
      data-cantrip-loading=""
    >
      <div aria-hidden="true" className="relative">
        <span className="cantrip-loading__mark">
          <span className="cantrip-loading__shimmer" />
        </span>
        {showLabel && (
          <span className="absolute left-1/2 top-full mt-3 -translate-x-1/2 whitespace-nowrap text-sm text-muted-foreground">
            {label}
          </span>
        )}
      </div>
    </div>
  );
}
