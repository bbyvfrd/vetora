import * as React from 'react'
import { Icon } from './Icon.js'
import { cx } from './util.js'

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** Text beside the box. Always required; clicking it toggles the box. */
  label: string
  /** Mixed state for a "select all" box when only some rows are selected. */
  indeterminate?: boolean
  /** Helper text under the label. */
  hint?: string
}

/** A checkbox for options that can each be on or off, saved with the form. */
export function Checkbox({ label, indeterminate = false, hint, id, className, disabled, ...rest }: CheckboxProps) {
  const auto = React.useId()
  const fieldId = id || auto
  const ref = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <div className={cx('vt-check', disabled && 'is-disabled', className)}>
      <span className="vt-check-box">
        <input
          {...rest}
          ref={ref}
          id={fieldId}
          type="checkbox"
          disabled={disabled}
          aria-describedby={hint ? `${fieldId}-hint` : undefined}
        />
        <span className="vt-check-mark" aria-hidden="true">
          {indeterminate ? <span className="vt-check-dash" /> : <Icon name="check" size="sm" />}
        </span>
      </span>
      <span className="vt-check-text">
        <label htmlFor={fieldId}>{label}</label>
        {hint ? (
          <span id={`${fieldId}-hint`} className="vt-check-hint">
            {hint}
          </span>
        ) : null}
      </span>
    </div>
  )
}

export interface CheckboxGroupProps {
  /** The question the boxes answer together. Shown above them and read out with each one. */
  label: string
  /** The boxes, in the order they are shown. */
  options: { value: string; label: string; hint?: string; disabled?: boolean }[]
  /** The values that are ticked. */
  value: readonly string[]
  /** Called with every ticked value, in the order of the options. */
  onChange: (value: string[]) => void
  /** Error message under the boxes. */
  error?: string
  required?: boolean
  className?: string
}

/** A set of options of which several can be chosen at once: a person's roles. */
export function CheckboxGroup({ label, options, value, onChange, error, required, className }: CheckboxGroupProps) {
  const group = React.useId()
  const toggle = (toggled: string, on: boolean) =>
    onChange(options.map((o) => o.value).filter((v) => (v === toggled ? on : value.includes(v))))
  return (
    <fieldset
      className={cx('vt-radio-group', className)}
      aria-describedby={error ? `${group}-msg` : undefined}
      aria-invalid={error ? true : undefined}
    >
      <legend className="vt-label">
        {label}
        {required ? (
          <span className="vt-required" aria-hidden="true">
            {' '}
            *
          </span>
        ) : null}
      </legend>
      <div className="vt-radio-list is-vertical">
        {options.map((o) => (
          <Checkbox
            key={o.value}
            label={o.label}
            hint={o.hint}
            disabled={o.disabled}
            checked={value.includes(o.value)}
            onChange={(event) => toggle(o.value, event.target.checked)}
          />
        ))}
      </div>
      {error ? (
        <p id={`${group}-msg`} className="vt-field-msg is-error">
          <Icon name="error" filled size="sm" />
          <span>{error}</span>
        </p>
      ) : null}
    </fieldset>
  )
}
