'use client'

import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group'
import { Radio as RadioPrimitive } from '@base-ui/react/radio'
// RadioGroupPrimitive is the group component itself; RadioPrimitive.Root is each item.
import { cn } from '@/lib/utils'

export type RadioGroupOption = {
  value: string
  label: string
}

type RadioGroupProps = {
  value: string
  onValueChange: (value: string) => void
  options: ReadonlyArray<RadioGroupOption>
  disabled?: boolean
  className?: string
}

// Radio group styled to the app palette, built on the base-ui primitives.
function RadioGroup({
  value,
  onValueChange,
  options,
  disabled = false,
  className,
}: RadioGroupProps) {
  return (
    <RadioGroupPrimitive
      value={value}
      disabled={disabled}
      onValueChange={(next: unknown) => onValueChange(String(next))}
      className={cn('flex flex-col gap-1.5', className)}
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.value}
          value={option.value}
          className="group flex w-fit cursor-pointer items-center gap-2 text-sm text-primary-900 data-disabled:opacity-64"
        >
          <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-primary-300 bg-surface outline-none transition-colors group-data-checked:border-primary-900 group-focus-visible:ring-2 group-focus-visible:ring-primary-950 group-focus-visible:ring-offset-1">
            <RadioPrimitive.Indicator className="size-2 rounded-full bg-primary-900 data-unchecked:hidden" />
          </span>
          <span>{option.label}</span>
        </RadioPrimitive.Root>
      ))}
    </RadioGroupPrimitive>
  )
}

export { RadioGroup }
