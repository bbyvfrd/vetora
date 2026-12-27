import { folded, normalisePhone, type Sex } from '@vetora/contracts'

/**
 * What the cells of a clinic's own list say (spec #108): the words, dates and amounts people write in Azerbaijani,
 * Russian and English. `undefined` is a text nobody can read; a blank cell never comes here.
 */

/** A table of words by what they mean, as they are looked up: folded. */
function wordsFor<Meaning extends string>(words: Record<Meaning, string>): Map<string, Meaning> {
  const entries = Object.entries(words) as [Meaning, string][]
  return new Map(entries.flatMap(([meaning, list]) => list.split(',').map((word) => [folded(word), meaning] as const)))
}

/** The species' codes by what people call them, beside the catalog's own names. */
const SPECIES = wordsFor({
  dog: 'dog,dogs,canine,it,itlər,köpək,küçük,собака,собаки,пёс,щенок',
  cat: 'cat,cats,kitten,feline,pişik,pişiklər,кошка,кошки,кот,коты,котёнок',
  rabbit: 'rabbit,rabbits,dovşan,кролик,кролики',
  bird: 'bird,birds,parrot,quş,quşlar,tutuquşu,птица,птицы,попугай',
  reptile: 'reptile,turtle,tortoise,snake,lizard,sürünən,tısbağa,ilan,рептилия,черепаха,змея,ящерица',
  rodent:
    'rodent,hamster,guinea pig,rat,gəmirici,hamster,siçovul,грызун,хомяк,морская свинка,крыса,шиншилла,çinçilla,şinşilla,chinchilla',
  other: 'other,digər,başqa,другое,другой,другая,прочее',
})

/** A species' code; the catalog's names are the caller's to look in first. */
export const speciesCodeOf = (text: string): string | undefined => SPECIES.get(folded(text))

const SEX = wordsFor<Sex>({
  male: 'm,male,boy,e,erkək,oğlan,м,муж,муж.,мужской,самец,мальчик,кобель,кот',
  female: 'f,female,girl,d,dişi,qız,ж,жен,жен.,женский,самка,девочка,сука,кошка',
  unknown: '?,-,unknown,bilinmir,məlum deyil,неизвестно,неизвестен,не известно',
})
/** The words that say the sex and that the animal cannot breed at once. */
const NEUTERED_SEX = wordsFor<'male' | 'female'>({
  male: 'mn,m/n,male neutered,neutered male,кастрат,кастрирован,кастрированный,axtalanmış',
  female: 'fs,f/s,fn,female spayed,spayed female,spayed,стерилизована,стерилизованная,кастрирована',
})

/** A sex, and whether the word says the animal is neutered too. */
export function sexOf(text: string): { sex: Sex; neutered: boolean } | undefined {
  const word = folded(text)
  const neutered = NEUTERED_SEX.get(word)
  if (neutered) return { sex: neutered, neutered: true }
  const sex = SEX.get(word)
  return sex && { sex, neutered: false }
}

const ANSWERS = wordsFor({
  yes:
    'yes,y,true,1,+,x,bəli,hə,var,да,есть,neutered,spayed,sterilized,sterilised,castrated,axtalanıb,axtalanmış,' +
    'sterilizə olunub,sterilizə edilib,кастрат,кастрирован,кастрирована,стерилизован,стерилизована',
  no: 'no,n,false,0,-,xeyr,yox,нет,не кастрирован,не кастрирована,не стерилизован,не стерилизована',
})

/** A yes or a no, such as whether the animal is neutered. */
export function yesOf(text: string): boolean | undefined {
  const answer = ANSWERS.get(folded(text))
  return answer && answer === 'yes'
}

/** A day as the calendar has it, `YYYY-MM-DD`; undefined for a 31 February. */
function dayOf(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day))
  const is = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return is && year >= 1900 ? date.toISOString().slice(0, 10) : undefined
}

/** The century of a year written with two digits: the last one that is not after `today`. */
const fullYear = (text: string, today: string) => {
  if (text.length === 4) return Number(text)
  const century = Number(today.slice(0, 2)) * 100
  return century + Number(text) - (Number(text) > Number(today.slice(2, 4)) ? 100 : 0)
}

/**
 * A birth date: a day as a workbook has it or as people write it, day first; a month or a year alone is its first
 * day, and roughly known.
 */
export function birthDateOf(text: string, today: string): { day: string; estimate: boolean } | undefined {
  const exact = (day: string | undefined) => (day ? { day, estimate: false } : undefined)
  const rough = (day: string | undefined) => (day ? { day, estimate: true } : undefined)
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
  if (iso) return exact(dayOf(Number(iso[1]), Number(iso[2]), Number(iso[3])))
  const written = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\.?$/.exec(text)
  if (written) return exact(dayOf(fullYear(written[3] ?? '', today), Number(written[2]), Number(written[1])))
  const month = /^(\d{1,2})[./-](\d{4})$/.exec(text)
  if (month) return rough(dayOf(Number(month[2]), Number(month[1]), 1))
  const year = /^(\d{4})$/.exec(text)
  return year ? rough(dayOf(Number(year[1]), 1, 1)) : undefined
}

/** A phone in E.164: the first, where a cell has several. */
export function phoneOf(text: string): { written: string; normalised: string } | undefined {
  for (const part of [...text.split(/[,;/\n]/), text]) {
    const written = part.trim()
    const normalised = normalisePhone(written)
    if (normalised && written.length <= 40) return { written, normalised }
  }
  return undefined
}

/** The 15 digits of a microchip, whatever they are grouped with. */
export const microchipOf = (text: string): string | undefined => /^\d{15}$/.exec(text.replace(/[\s.-]/g, ''))?.[0]

/**
 * An amount in minor units: `1 250,50`, `1250.5`, `1.250,50`, `40 AZN`. With both marks the later one is the decimal
 * mark; one with three digits after it could be either, so it is not read.
 */
export function amountOf(text: string): bigint | undefined {
  const written = text.replace(/\s|₼|azn|man(?:at|\.)?$/giu, '')
  const plain = written.replace(
    /^(-?\d{1,3})((?:,\d{3})+)(?=\.\d{1,2}$)|^(-?\d{1,3})((?:\.\d{3})+)(?=,\d{1,2}$)/,
    (whole) => whole.replace(/[.,]/g, ''),
  )
  const read = /^(-?)(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(plain)
  if (!read) return undefined
  const minor = BigInt(read[2] ?? 0) * 100n + BigInt((read[3] ?? '').padEnd(2, '0'))
  return read[1] ? -minor : minor
}

export const isTooLong = (text: string | null | undefined, max: number) => (text?.length ?? 0) > max
