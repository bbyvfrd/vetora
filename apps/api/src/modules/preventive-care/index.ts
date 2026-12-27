/**
 * The public interface of the Preventive Care module (spec 0001, "Repository layout"; spec #90, ADR 0017): what an
 * animal was given on a schedule, the protocols that say when the next one is, what is due and what was done about it
 * (#91, #92, #93). Every function runs in the request's transaction. It calls no other module: whoever records holds the animal first.
 */
export {
  askRecheck,
  bookDue,
  dueBetween,
  dueOf,
  endRecheck,
  holdDue,
  markDue,
  type OpenItem,
  openItem,
  recheckOf,
  standingOf,
} from './due.js'
export { addProtocol, allProtocols, changeProtocol, type ProtocolInput, protocolsFor } from './protocols.js'
export {
  type GivenElsewhere,
  type Giving,
  type RecordRefusal,
  recordElsewhere,
  recordGiving,
  recordsOf,
  type Scheduled,
  schedulesOf,
  takeOff,
} from './records.js'
