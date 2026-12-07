'use client'

import { Slider as SliderPrimitive } from '@base-ui/react/slider'

import { cn } from '@/lib/utils'

type SliderProps = {
  value: number
  onValueChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  id?: string
  className?: string
  'aria-label'?: string
}

// Range slider styled to the app palette, built on the base-ui primitive.
function Slider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  id,
  className,
  ...props
}: SliderProps) {
  return (
    <SliderPrimitive.Root
      id={id}
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={(next) =>
        onValueChange(Array.isArray(next) ? (next[0] ?? min) : next)
      }
      className={cn(
        'relative flex h-5 w-full touch-none select-none items-center data-disabled:opacity-64',
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Control className="relative h-1.5 w-full">
        <SliderPrimitive.Track className="absolute inset-0 rounded-full bg-primary-200" />
        <SliderPrimitive.Indicator className="absolute left-0 h-full rounded-full bg-primary-900" />
        <SliderPrimitive.Thumb
          className="size-4 rounded-full border border-primary-900/10 bg-surface shadow-sm transition-transform duration-100 data-dragging:scale-110 data-focus-visible:ring-2 data-focus-visible:ring-primary-950 data-focus-visible:ring-offset-1"
          aria-label={props['aria-label'] ?? 'slider'}
        />
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  )
}

export { Slider }
