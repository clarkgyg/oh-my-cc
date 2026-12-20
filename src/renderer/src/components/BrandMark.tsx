const PETAL_PATH =
  'M 531.64 387.77 L 579.76 137.00 A 69 69 0 1 0 444.24 137.00 L 492.36 387.77 A 20 20 0 0 0 531.64 387.77 Z'
const PETAL_COLORS = ['#E5484D', '#2E6BE6', '#2BA471'] as const

/**
 * The oh-my-cc brand mark: twelve equal rounded rays with a dark hub.
 * Red, blue and green repeat four times around the circle.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 1024 1024"
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
    >
      {Array.from({ length: 12 }, (_, index) => (
        <path
          key={index}
          d={PETAL_PATH}
          fill={PETAL_COLORS[index % 3]}
          transform={`rotate(${index * 30} 512 512)`}
        />
      ))}
      <circle cx="512" cy="512" r="48" fill="#1E2A38" />
    </svg>
  )
}
