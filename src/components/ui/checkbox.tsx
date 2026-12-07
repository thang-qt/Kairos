'use client'

import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon } from '@hugeicons/core-free-icons'

import { cn } from '@/lib/utils'

type CheckboxProps = {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  id?: string
  className?: string
  'aria-label'?: string
}

// Checkbox styled to the app palette, built on the base-ui primitive.
function Checkbox({
  checked,
  onCheckedChange,
  disabled = false,
  id,
  className,
  ...props
}: CheckboxProps) {
  return (
    <CheckboxPrimitive.Root
      id={id}
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => onCheckedChange(next)}
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded border border-primary-300 bg-surface text-primary-50 outline-none transition-colors data-checked:border-primary-900 data-checked:bg-primary-900 data-disabled:opacity-64 focus-visible:ring-2 focus-visible:ring-primary-950 focus-visible:ring-offset-1',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center data-unchecked:hidden">
        <HugeiconsIcon
          icon={Tick02Icon}
          size={20}
          strokeWidth={1.5}
          className="size-3"
        />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
