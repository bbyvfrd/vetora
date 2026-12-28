import { type ClientListField, type DebtListField, folded } from '@vetora/contracts'

/**
 * The headings clinics give the columns of their own lists (spec #108, story 1), by the field each holds, in
 * Azerbaijani, Russian and English; those of the blank list are among them.
 */

export type ListField = ClientListField | DebtListField

const HEADINGS: Record<ListField, string> = {
  ownerName:
    'owner,client,owner name,client name,full name,name of owner,owners full name,sahib,sahibi,müştəri,sahibin adı soyadı,' +
    'sahibin tam adı,ad soyad,soyad ad,soyadı adı,ad soyad ata adı,soyad ad ata adı,владелец,хозяин,клиент,фио,' +
    'фио владельца,фио клиента,фио хозяина,владелец фио,фамилия имя,фамилия имя отчество',
  lastName:
    'last name,surname,family name,owners last name,owner last name,client last name,soyad,soyadı,sahibin soyadı,фамилия,фамилия владельца,фамилия клиента',
  firstName:
    'first name,given name,owners first name,owner first name,client first name,ad,adı,sahibin adı,имя,имя владельца,имя клиента',
  patronymic:
    'patronymic,middle name,owners patronymic,ata adı,atasının adı,sahibin ata adı,отчество,отчество владельца',
  phone:
    'phone,phone number,telephone,mobile,mobile phone,tel,telefon,telefon nömrəsi,mobil,mobil telefon,mobil nömrə,nömrə,' +
    'əlaqə nömrəsi,телефон,номер телефона,тел,моб,мобильный,мобильный телефон,сотовый,контакт',
  petName:
    'pet,pet name,patient,patient name,patients name,animal,animal name,heyvan,heyvanın adı,pasiyent,pasiyentin adı,ləqəb,' +
    'ləqəbi,кличка,кличка животного,кличка питомца,питомец,имя питомца,имя животного,животное,пациент',
  species: 'species,animal type,kind,type,növ,növü,heyvan növü,heyvanın növü,вид,вид животного',
  breed: 'breed,cins,heyvanın cinsi,порода',
  sex: 'sex,gender,cinsiyyət,cinsiyyəti,пол,пол животного',
  neutered:
    'neutered,spayed,sterilized,sterilised,castrated,spayed neutered,qısırlaşdırılıb,sterilizasiya,sterilizə,kastrasiya,' +
    'axtalanma,стерилизация,стерилизован,кастрация,кастрирован,кастрация стерилизация',
  birthDate:
    'birth date,birthdate,date of birth,birthday,dob,born,year of birth,doğum tarixi,doğulduğu tarix,doğum ili,təvəllüd,' +
    'дата рождения,год рождения,др,д р,рождение,родился',
  colour: 'colour,color,coat,coat colour,rəng,rəngi,окрас,цвет,масть',
  microchip:
    'microchip,microchip number,chip,chip number,mikroçip,mikroçip nömrəsi,çip,çip nömrəsi,микрочип,номер микрочипа,чип,' +
    'номер чипа',
  amount:
    'amount,debt,balance,balance due,owed,owes,borc,borcu,borc məbləği,məbləğ,qalıq,qalıq borc,əvvəlki borc,долг,' +
    'сумма долга,сумма,остаток,задолженность,баланс',
}

/** A heading as it is looked up: no marks, Ф.И.О. as one word, and nothing in brackets, where a unit or an example goes. */
const plain = (heading: string) =>
  folded(
    heading
      .replace(/\(.*?\)/g, ' ')
      .replace(/['’`]/g, '')
      .replace(/(?<!\p{L})(\p{L})\.(?=\p{L}(?!\p{L}))/gu, '$1')
      .replace(/[^\p{L}\p{N}]+/gu, ' '),
  )

const FIELDS = new Map(
  (Object.entries(HEADINGS) as [ListField, string][]).flatMap(([field, headings]) =>
    headings.split(',').map((heading) => [plain(heading), field] as const),
  ),
)

/** What a column holds, by its heading alone; undefined for one nobody has thought of. */
export const headingField = (heading: string): ListField | undefined => FIELDS.get(plain(heading))

/** The column of each field, by the list's headings: the first that says so. */
export function columnsOf<Field extends ListField>(
  listed: readonly { at: number; heading: string }[],
  fields: readonly Field[],
): Partial<Record<Field, number>> {
  const columns: Partial<Record<Field, number>> = {}
  for (const { at, heading } of listed) {
    const field = fields.find((one) => one === headingField(heading))
    if (field && columns[field] === undefined) columns[field] = at
  }
  return columns
}
