/**
 * The public interface of the Scheduling & Resources module (spec 0001, "Repository layout"; spec #79): what
 * appointments are booked with, the appointments (#80), the Queue and what a visit starts from (#81). Every function
 * runs in the request's transaction.
 */
export {
  type AppointmentChange,
  appointmentStates,
  appointmentsBetween,
  appointmentsOf,
  bookAppointment,
  cancelAppointment,
  confirmAppointment,
  markNoShow,
  type PlanRefusal,
  planAppointment,
  readAppointment,
} from './appointments.js'
export {
  arrivalOf,
  beginHouseCall,
  type CheckInOutcome,
  callIn,
  checkInBooked,
  checkInUnbooked,
  giveToOwner,
  leaveQueue,
  queue,
  type Turn,
  turnDone,
  turnUndone,
  waitingArrival,
  walkStraightIn,
} from './arrivals.js'
export { addFirstRoom, changeType, saveRoom, scheduleSetup } from './setup.js'
