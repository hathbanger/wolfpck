import { useState } from 'react'
import { pairingCode, pairingCodeLength, pastedPairingCode } from './pairing-code'

// One real input drawn as boxes, so typing, paste, backspace and one-time-code autofill stay native
// and focus never has to jump between fields.
export function PairingCodeInput({
  value,
  busy,
  onChange,
  onComplete,
}: {
  value: string
  busy: boolean
  onChange: (code: string) => void
  onComplete: (code: string) => void
}) {
  const [focused, setFocused] = useState(false)
  const active = Math.min(value.length, pairingCodeLength - 1)

  function change(next: string) {
    if (busy || next === value) return
    onChange(next)
    if (next.length === pairingCodeLength) onComplete(next)
  }
  // The boxes only show a position at the end, so a click must not leave the caret in the middle.
  function caretToEnd(input: HTMLInputElement) {
    if (input.selectionStart === input.selectionEnd) input.setSelectionRange(input.value.length, input.value.length)
  }

  return (
    <span className="server-code">
      <input
        className="server-code-input"
        required
        type="text"
        inputMode="text"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        readOnly={busy}
        value={value}
        onChange={(e) => change(pairingCode(e.target.value))}
        onPaste={(e) => {
          const pasted = pastedPairingCode(e.clipboardData.getData('text'))
          if (pasted === undefined) return
          e.preventDefault()
          if (pasted) change(pasted)
        }}
        onFocus={(e) => {
          setFocused(true)
          caretToEnd(e.currentTarget)
        }}
        onBlur={() => setFocused(false)}
        onClick={(e) => caretToEnd(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'Home') e.preventDefault()
        }}
      />
      <span className="server-code-boxes" aria-hidden="true">
        {Array.from({ length: pairingCodeLength }, (_, i) => [
          i === pairingCodeLength / 2 && (
            <span key="dash" className="server-code-dash">
              -
            </span>
          ),
          <span key={i} className={focused && !busy && i === active ? 'server-code-box active' : 'server-code-box'}>
            {value[i]}
          </span>,
        ])}
      </span>
    </span>
  )
}
