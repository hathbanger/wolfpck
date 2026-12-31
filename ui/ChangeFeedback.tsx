import { ArrowUp, ArrowDown, Minus, Undo2 } from 'lucide-react'
import './change-feedback.css'

export type ChangeRating = 'better' | 'same' | 'worse'
const options = [
  { id: 'better', label: 'Better', Icon: ArrowUp },
  { id: 'same', label: 'Same', Icon: Minus },
  { id: 'worse', label: 'Worse', Icon: ArrowDown },
] as const

// The caller binds this control to the exact change, and owns persistence.
export function ChangeFeedback({
  value,
  onChange,
  disabled = false,
  question = 'Did this change help?',
}: {
  value: ChangeRating | null
  onChange: (value: ChangeRating | null) => void
  disabled?: boolean
  question?: string
}) {
  return (
    <div className="change-feedback" role="group" aria-label={question}>
      <strong>{question}</strong>
      {options.map(({ id, label, Icon }) => (
        <button
          type="button"
          key={id}
          disabled={disabled}
          data-choice={id}
          aria-pressed={value === id}
          onClick={() => {
            if (value !== id) onChange(id)
          }}
        >
          <Icon size={15} />
          {label}
        </button>
      ))}
      {value && (
        <button type="button" disabled={disabled} aria-label="Clear change rating" onClick={() => onChange(null)}>
          <Undo2 size={14} />
          Undo
        </button>
      )}
    </div>
  )
}
