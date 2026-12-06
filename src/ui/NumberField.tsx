import { useEffect, useRef, useState } from 'react'

interface NumberFieldProps {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  suffix?: string
  /** cifre mostrate quando il campo non è in modifica */
  digits?: number
}

const format = (value: number, digits: number) => String(Number(value.toFixed(digits)))

/**
 * Campo numerico che si lascia digitare.
 * Mentre si scrive il testo resta quello dell'utente (vuoto, "2,", "0.0"…): il valore
 * passa al progetto solo quando è un numero valido dentro i limiti. All'uscita dal
 * campo un testo non valido torna all'ultimo valore buono. Accetta la virgola.
 */
export default function NumberField({
  label,
  value,
  onChange,
  min = 0,
  max = 50,
  step = 0.05,
  suffix = 'm',
  digits = 3,
}: NumberFieldProps) {
  const [draft, setDraft] = useState(() => format(value, digits))
  const editing = useRef(false)

  // il valore può cambiare da fuori (undo, trascinamento, altro pannello)
  useEffect(() => {
    if (!editing.current) setDraft(format(value, digits))
  }, [value, digits])

  const parse = (text: string): number | null => {
    const next = Number(text.trim().replace(',', '.'))
    if (!text.trim() || !Number.isFinite(next)) return null
    return next
  }

  const commit = (text: string) => {
    const next = parse(text)
    if (next === null) return
    const clamped = Math.min(max, Math.max(min, next))
    if (Math.abs(clamped - value) > 1e-9) onChange(clamped)
  }

  const invalid = (() => {
    const next = parse(draft)
    return next === null || next < min - 1e-9 || next > max + 1e-9
  })()

  return (
    <label className="field">
      <span>{label}</span>
      <div className={invalid ? 'input-row invalid' : 'input-row'}>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={invalid}
          title={`da ${min} a ${max}${suffix ? ` ${suffix}` : ''}`}
          value={draft}
          onFocus={(event) => {
            editing.current = true
            event.currentTarget.select()
          }}
          onChange={(event) => {
            setDraft(event.target.value)
            const next = parse(event.target.value)
            // in diretta solo i valori già dentro i limiti: "1" mentre si scrive "1,8" non deve passare per il minimo
            if (next !== null && next >= min && next <= max && Math.abs(next - value) > 1e-9) onChange(next)
          }}
          onBlur={(event) => {
            editing.current = false
            commit(event.target.value)
            setDraft(format(Math.min(max, Math.max(min, parse(event.target.value) ?? value)), digits))
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
            } else if (event.key === 'Escape') {
              editing.current = false
              setDraft(format(value, digits))
              event.currentTarget.blur()
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              const base = parse(draft) ?? value
              const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1)
              const next = Math.min(max, Math.max(min, Math.round((base + delta) / step) * step))
              setDraft(format(next, digits))
              onChange(next)
            }
          }}
        />
        {suffix && <em>{suffix}</em>}
      </div>
    </label>
  )
}
