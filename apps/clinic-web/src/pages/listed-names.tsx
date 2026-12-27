import { type Descriptions, LISTED_NAME_MAX } from '@vetora/contracts'
import { languageNames, languages } from '@vetora/i18n'
import { compareText, FormSection, fold, TextField } from '@vetora/ui'
import {
  type Control,
  Controller,
  type FieldPath,
  type FieldValues,
  type UseFormSetError,
  useFormState,
} from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { refusalsOf } from '../api/refusals'
import { nameIn } from '../names'

/** What a service and a product of the price list share (#105, #106): their three names, and how a list is searched. */

const typedName = z
  .string()
  .trim()
  .max(LISTED_NAME_MAX)
  .transform((text) => text || null)

/** The names as they are typed, blank for a language without one; one language at least. */
export const typedNames = z
  .object({ az: typedName, ru: typedName, en: typedName })
  .refine((names) => Object.values(names).some(Boolean), { path: ['az'], message: 'none' })

export const namesTyped = (names?: Descriptions) => ({
  az: names?.az ?? '',
  ru: names?.ru ?? '',
  en: names?.en ?? '',
})

type Named = FieldValues & { names: z.input<typeof typedNames> }

/** The names a 409 says are on the list already, each put on its own field. Whether there were any. */
export function markTakenNames<Fields extends Named>(error: unknown, setError: UseFormSetError<Fields>) {
  const taken = refusalsOf(error).filter(({ code }) => code === 'name_taken')
  for (const { path } of taken) setError(path.join('.') as FieldPath<Fields>, { type: 'taken' }, { shouldFocus: true })
  return taken.length > 0
}

/** The name in each language of the product, none of them required alone. */
export function NamesFields<Fields extends Named>({
  control,
}: {
  control: Control<Fields, unknown, unknown & FieldValues>
}) {
  const { t } = useTranslation()
  const { errors } = useFormState({ control })
  // A name typed in one language is what another's "one at least" was waiting for.
  const others = languages.map((language) => `names.${language}` as FieldPath<Fields>)
  return (
    <FormSection title={t('priceList.names')} description={t('priceList.namesNote')} columns={1}>
      {languages.map((language) => (
        <Controller
          key={language}
          control={control}
          name={`names.${language}` as FieldPath<Fields>}
          rules={{ deps: Object.keys(errors.names ?? {}).length > 0 ? others : [] }}
          render={({ field, fieldState }) => (
            <TextField
              label={languageNames[language]}
              lang={language}
              autoComplete="off"
              maxLength={LISTED_NAME_MAX}
              {...field}
              error={fieldState.error && t(fieldState.error.type === 'taken' ? 'field.nameOnList' : 'field.names')}
            />
          )}
        />
      ))}
    </FormSection>
  )
}

type Shown<Item> = {
  text: string
  withOff: boolean
  language: string
  /** Which group an entry is in, by its place among them; in a group, the names decide. */
  groupOf?: (item: Item) => number
}

/** What a list shows of all it holds: those a search finds by any of their names, those off the list when asked for. */
export function foundOnList<Item extends { names: Descriptions; active: boolean }>(
  items: Item[],
  { text, withOff, language, groupOf = () => 0 }: Shown<Item>,
) {
  const wanted = fold(text.trim())
  return items
    .filter(({ active }) => active || withOff)
    .filter(({ names }) => fold(Object.values(names).filter(Boolean).join(' ')).includes(wanted))
    .toSorted((a, b) => groupOf(a) - groupOf(b) || compareText(nameIn(a.names, language), nameIn(b.names, language)))
}
