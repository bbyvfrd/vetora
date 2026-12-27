/**
 * The public interface of the Preventive Care module (spec 0001, "Repository layout"; spec #90, ADR 0017): what an
 * animal was given on a schedule, the protocols that say when the next one is, and what is due (#91). Every function
 * runs in the request's transaction. It calls no other module: whoever records holds the animal first.
 */
export { dueOf } from './due.js'
export { protocolsFor } from './protocols.js'
export { type Giving, type RecordRefusal, recordGiving, recordsOf, type Scheduled, schedulesOf } from './records.js'
