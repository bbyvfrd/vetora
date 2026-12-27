import { rootCause } from '../log.js'

/**
 * The rule errors the database raises (spec 0002, "Interface surface"; docs/domain.md §8): a RAISE EXCEPTION whose
 * MESSAGE starts with the rule name and whose SQLSTATE is a five character code in the VT class, one per rule (the
 * deferred checks share one and name their rule in the message), so a handler can map a failed statement or commit (a
 * deferred check surfaces at COMMIT) to a problem detail by the code. The message names the rule, and at most a table, column, or status, nothing personal; scrubError() drops
 * detail, hint, and where as for any Postgres error. A new rule adds its row here and raises the same code in its
 * function; the deferred checks share one code (INCOMPLETE_RULE_CODE) and name their rule in the message.
 */
export const ruleErrors = {
  /** IN-1: a write with app.actor_id unset or empty on a session other than vetora_migrator (current_actor()). */
  'vetora.no_actor': 'VT001',
  /** AC-9, and CR-1, RX-4, BL-6 behind it: a set once column changed after it was set, or a set once class row changed outside its named columns (set_once()). */
  'vetora.set_once': 'VT002',
  /** CR-1, RX-4, BL-3, BL-6, IN-6: a frozen row, or a child row of one, changed or deleted (freeze_record(), lock_parent()). */
  'vetora.frozen_record': 'VT003',
  /** AC-13: occurred_at earlier than now() minus practice_settings.backdate_limit_hours (assert_backdate_limit()); the future half is the table's CHECK. */
  'vetora.backdated_too_far': 'VT004',
  /** CR-2, RX-2: a visit finalised or a prescription issued by someone other than the acting, active veterinarian (finalise_encounter(), issue_prescription()). */
  'vetora.not_veterinarian': 'VT006',
  /** CR-4, AC-14: a visit finalised or a prescription issued without the patient's current care relationship with that vet, or any vet under delegation (finalise_encounter(), issue_prescription()). */
  'vetora.no_care_relationship': 'VT007',
  /** Spec 0002: a visit finalised with a blank reason for visit (finalise_encounter()). */
  'vetora.reason_for_visit_required': 'VT008',
  /** CR-5: a visit finalised without who told the reason and the history (finalise_encounter()). */
  'vetora.reporter_required': 'VT009',
  /** RX-3, AC-3: a movement taking more than its lot holds (apply_stock_movement()). */
  'vetora.stock_below_zero': 'VT010',
  /** IN-5: a movement at another location than its lot's (apply_stock_movement()), or a count of a place or a lot that is elsewhere (check_stock_count(), read_expected()). */
  'vetora.stock_location_mismatch': 'VT011',
  /** Spec #41: a prescription issued with no live line (issue_prescription()). */
  'vetora.prescription_line_required': 'VT012',
  /** RX-2: a visit discarded while a prescription issued on it stands (refuse_discard_with_medicines()). */
  'vetora.visit_has_medicines': 'VT013',
  /** RX-5, PT-2, AC-6: a dose calculation whose weight is not the patient's, not a weight, or not its exact value (check_dose_weight()). */
  'vetora.wrong_dose_weight': 'VT014',
  /** RX-2, AC-3: a dispense of a line that is not on an issued prescription, is removed, or is to buy at a pharmacy (check_dispense()). */
  'vetora.not_dispensable': 'VT015',
  /** AC-3: dispenses adding up to more than their line's quantity (check_dispense()). */
  'vetora.more_than_prescribed': 'VT016',
  /** RX-1, AC-3: a medicine dispensed or given from a lot that is expired, put aside, elsewhere or of another product (require_usable_lot()). */
  'vetora.lot_not_usable': 'VT017',
  /** Spec #41: a prescription cancelled after something of it was dispensed (refuse_cancel_dispensed()). */
  'vetora.prescription_dispensed': 'VT018',
  /** HS-3: a visit discarded after something was given at it (refuse_discard_with_medicines()). */
  'vetora.visit_has_administrations': 'VT019',
  /** ADR 0012: a payment dated to a day its location has closed (refuse_closed_day()). */
  'vetora.day_closed': 'VT020',
  /** Spec #59: a day closed with totals that are not its payments' (check_day_close()). */
  'vetora.wrong_day_totals': 'VT021',
  /** Spec #59: a day closed before it comes (check_day_close()). */
  'vetora.day_to_come': 'VT022',
  /** Spec 0002: a transfer of two lots that are not one series at two places, or of one that is set aside (check_stock_transfer()). */
  'vetora.wrong_transfer_lot': 'VT023',
  /** Spec 0002, ADR 0014: a prescription only product sold over the counter (check_sale()). */
  'vetora.needs_prescription': 'VT024',
  /** Spec 0002, "State machines"; ADR 0015: an appointment or an arrival put in a status that does not follow its own (check_move()). */
  'vetora.wrong_move': 'VT025',
  /** CR-1, ADR 0016: an amendment of a visit that is still a draft, or was cancelled (check_amendment()). */
  'vetora.not_finalised': 'VT026',
  /** ADR 0021: a list brought in, or taken back, after the clinic went live (refuse_closed_import(), revert_import()). */
  'vetora.import_closed': 'VT027',
  /** ADR 0021: an import taken back whose clients or animals something else names by now (revert_import()). */
  'vetora.import_in_use': 'VT028',
} as const satisfies Record<`vetora.${string}`, `VT${string}`>

/**
 * The deferred checks' family (RX-3, IN-3; AC-3, AC-12; spec 0002, "Who writes", "Interface surface": assert_*):
 * every deferred assert_<rule>() constraint trigger raises this one code when the transaction commits, with the
 * message `vetora.incomplete_<rule>: <missing row>`, so a handler maps a failed commit by the code and reads which rule
 * and which companion row from the message (ruleOf(), missingRowOf()). A new deferred check adds no row above: its
 * rule name is the message's. (assert_backdate_limit() is immediate, named by its ticket, and has VT004 above.)
 */
export const INCOMPLETE_RULE_CODE = 'VT005'

/** A deferred check's rule, as its message starts. */
export type IncompleteRule = `vetora.incomplete_${string}`

export type RuleName = keyof typeof ruleErrors | IncompleteRule
type RuleCode = (typeof ruleErrors)[keyof typeof ruleErrors]

const rulesByCode = new Map<string, RuleName>(
  (Object.entries(ruleErrors) as [RuleName, RuleCode][]).map(([name, code]) => [code, name]),
)

/**
 * The rule a failed query or commit broke, from the SQLSTATE of the Postgres error at the root of `error` (Drizzle
 * wraps it as the `cause`), and for a deferred check from its message; undefined for any other error.
 * @public
 */
export function ruleOf(error: unknown): RuleName | undefined {
  const root = postgresError(error)
  if (!root) return undefined
  if (root.code === INCOMPLETE_RULE_CODE) return incompleteOf(root.message)?.rule
  return rulesByCode.get(root.code)
}

/** The companion row a deferred check found missing when the transaction committed, by table name; undefined for any other error. */
export function missingRowOf(error: unknown): string | undefined {
  const root = postgresError(error)
  return root?.code === INCOMPLETE_RULE_CODE ? incompleteOf(root.message)?.missing : undefined
}

const INCOMPLETE_MESSAGE = /^(vetora\.incomplete_[a-z0-9_]+): (\S.*)$/

function incompleteOf(message: string): { rule: IncompleteRule; missing: string } | undefined {
  const match = INCOMPLETE_MESSAGE.exec(message)
  const [, rule, missing] = match ?? []
  if (!rule || !missing) return undefined
  return { rule: rule as IncompleteRule, missing }
}

/** The SQLSTATEs of the key constraints a handler expects to meet: a unique index, an exclusion constraint. */
const KEY_VIOLATIONS = new Set(['23505', '23P01'])

/**
 * The unique index or exclusion constraint a failed statement ran into, by name, so a handler answers a known clash
 * (a microchip already recorded) as a refusal rather than an error; undefined for any other error. Only the name is
 * read: the error's detail carries the clashing value, which never leaves (scrubError()).
 * @public
 */
export function violatedKeyOf(error: unknown): string | undefined {
  const root = rootCause(error)
  if (!root || typeof root !== 'object' || !('code' in root) || typeof root.code !== 'string') return undefined
  if (!KEY_VIOLATIONS.has(root.code)) return undefined
  return 'constraint' in root && typeof root.constraint === 'string' ? root.constraint : undefined
}

/** SQLSTATE character_not_in_repertoire: text holding a NUL, which Postgres stores in no text column. */
const UNSTORABLE_TEXT = '22021'

/** Whether a query failed because the text sent cannot be stored: the request's fault, not the server's. */
export function isUnstorableText(error: unknown): boolean {
  return postgresError(error)?.code === UNSTORABLE_TEXT
}

/** The Postgres error at the root of the cause chain, when there is one: its SQLSTATE and message. */
function postgresError(error: unknown): { code: string; message: string } | undefined {
  const root = rootCause(error)
  if (!root || typeof root !== 'object' || !('code' in root) || typeof root.code !== 'string') return undefined
  return { code: root.code, message: 'message' in root && typeof root.message === 'string' ? root.message : '' }
}
