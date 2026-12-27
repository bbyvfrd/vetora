import type { UseQueryResult } from '@tanstack/react-query'
import { MEDICINE_ROUTES, MedicineRoute, ProductDose, type SpeciesList, SubstanceUnit } from '@vetora/contracts'
import { Button, FormSection, Select, TextField } from '@vetora/ui'
import { Controller, useFieldArray, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { nameIn } from '../names'
import { perKgUnit } from '../units'
import { LoadProblem } from './load-problem'
import type { ProductControl } from './ProductDialog'
import { rowActions } from './stacked'
import { asTyped, numberOrBlank, typedNumber } from './typed-number'
import { substanceUnits } from './typed-unit'

/** The doses of a product, one for a species and a route (#106; PT-3): what the dose calculator starts from. */

const { speciesId, usualPerKg, maxPerKg } = ProductDose.shape
export const typedDoses = z
  .array(
    z
      .object({
        speciesId,
        /** Blank for any. */
        route: z
          .literal('')
          .transform(() => null)
          .or(MedicineRoute),
        usualPerKg: typedNumber.pipe(usualPerKg),
        maxPerKg: numberOrBlank(maxPerKg.unwrap()),
        unit: SubstanceUnit,
      })
      .refine((dose) => dose.maxPerKg === null || dose.maxPerKg >= dose.usualPerKg, { path: ['maxPerKg'] }),
  )
  .superRefine((doses, ctx) => {
    doses.forEach(({ speciesId, route }, index) => {
      if (doses.findIndex((dose) => dose.speciesId === speciesId && dose.route === route) < index) {
        ctx.addIssue({ code: 'custom', path: [index, 'speciesId'], message: 'repeated' })
      }
    })
  })
type TypedDose = z.input<typeof typedDoses>[number]

export const doseTyped = (dose: ProductDose): TypedDose => ({
  speciesId: dose.speciesId,
  route: dose.route ?? '',
  usualPerKg: asTyped(dose.usualPerKg),
  maxPerKg: asTyped(dose.maxPerKg),
  unit: dose.unit,
})

type DosesFieldsProps = { control: ProductControl; species: UseQueryResult<SpeciesList> }

export function DosesFields({ control, species }: DosesFieldsProps) {
  const { t } = useTranslation()
  const { fields, append, remove } = useFieldArray({ control, name: 'doses' })
  const substance = useWatch({ control, name: 'concentration.unit' })
  return (
    <>
      {species.isError ? <LoadProblem onRetry={() => void species.refetch()} /> : null}
      <FormSection title={t('priceList.doses')} description={t('priceList.dosesNote')} columns={1}>
        <div style={rowActions}>
          <Button
            icon="add"
            onClick={() =>
              append(
                { speciesId: '', route: '', usualPerKg: '', maxPerKg: '', unit: substance || 'mg' },
                { focusName: `doses.${fields.length}.speciesId` },
              )
            }
          >
            {t('priceList.addDose')}
          </Button>
        </div>
      </FormSection>
      {fields.map(({ id }, index) => (
        <DoseFields
          key={id}
          control={control}
          index={index}
          species={species.data?.species ?? []}
          onRemove={() => remove(index)}
        />
      ))}
    </>
  )
}

type DoseFieldsProps = {
  control: ProductControl
  index: number
  species: SpeciesList['species']
  onRemove: () => void
}

function DoseFields({ control, index, species, onRemove }: DoseFieldsProps) {
  const { t, i18n } = useTranslation()
  const unit = useWatch({ control, name: `doses.${index}.unit` })
  const number = index + 1
  return (
    <FormSection title={t('priceList.dose', { number })} columns={3}>
      <Controller
        control={control}
        name={`doses.${index}.speciesId`}
        render={({ field, fieldState }) => (
          <Select
            label={t('patient.species')}
            required
            placeholder={t('action.select')}
            options={species.map((item) => ({ value: item.id, label: nameIn(item.name, i18n.language) }))}
            {...field}
            error={
              fieldState.error && t(fieldState.error.message === 'repeated' ? 'field.doseRepeated' : 'field.species')
            }
          />
        )}
      />
      <Controller
        control={control}
        name={`doses.${index}.route`}
        render={({ field }) => (
          <Select
            label={t('priceList.route')}
            options={[
              { value: '', label: t('priceList.anyRoute') },
              ...MEDICINE_ROUTES.map((route) => ({ value: route, label: t(`route.${route}`) })),
            ]}
            {...field}
          />
        )}
      />
      <Controller
        control={control}
        name={`doses.${index}.unit`}
        render={({ field }) => (
          <Select label={t('priceList.substanceUnit')} required options={substanceUnits(t)} {...field} />
        )}
      />
      <PerKgField control={control} name={`doses.${index}.usualPerKg`} label={t('priceList.usual')} unit={unit} />
      <PerKgField control={control} name={`doses.${index}.maxPerKg`} label={t('priceList.highest')} unit={unit} />
      <div style={{ ...rowActions, alignSelf: 'end' }}>
        <Button variant="ghost" icon="close" aria-label={t('priceList.removeDose', { number })} onClick={onRemove}>
          {t('action.remove')}
        </Button>
      </div>
    </FormSection>
  )
}

type PerKgFieldProps = {
  control: ProductControl
  name: `doses.${number}.${'usualPerKg' | 'maxPerKg'}`
  label: string
  unit: SubstanceUnit
}

function PerKgField({ control, name, label, unit }: PerKgFieldProps) {
  const { t } = useTranslation()
  const usual = name.endsWith('usualPerKg')
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          label={label}
          required={usual}
          inputMode="decimal"
          autoComplete="off"
          suffix={perKgUnit(t, unit)}
          {...field}
          error={fieldState.error && t(usual ? 'field.above0' : 'field.highestDose')}
        />
      )}
    />
  )
}
