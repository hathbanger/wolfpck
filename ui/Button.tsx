import React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { twMerge } from 'tailwind-merge'
const variants = cva('button', {
  variants: {
    variant: { default: 'primary', outline: 'btn-secondary', ghost: 'ghost' },
  },
  defaultVariants: { variant: 'outline' },
})
export function Button({
  asChild,
  variant,
  className,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof variants> & { asChild?: boolean }) {
  const Component = asChild ? Slot : 'button'
  return (
    <Component
      className={twMerge(variants({ variant }), className)}
      {...props}
    />
  )
}
