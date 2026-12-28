import type { ComponentProps } from 'react'

type Props = Omit<ComponentProps<'textarea'>, 'onChange' | 'value' | 'rows'> & {
  value: string
  onText: (text: string) => void
}

export function SayBox({ onText, ...rest }: Props) {
  return (
    <textarea
      {...rest}
      rows={1}
      onChange={(event) => onText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.currentTarget.form?.requestSubmit()
      }}
    />
  )
}
