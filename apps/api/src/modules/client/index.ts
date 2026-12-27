/**
 * The public interface of the Client module (spec 0001, "Repository layout"): finding clients by phone and registering
 * a client with their phone (#21); what a patient header shows of its owner, and names by id (#22);
 * clients found by name or phone, and the lock whatever moves their money takes (#61, #62); whose animals a word finds
 * (#84), and a client corrected (#85); the clients of a clinic's own list (#109). Every function runs in the request's transaction.
 */
export { type BroughtClient, bringClients, clientsToMatch } from './brought.js'
export {
  type ClientCard,
  type ClientInput,
  type ClientMatch,
  type ClientName,
  changeClient,
  clientCard,
  clientCards,
  clientExists,
  clientNames,
  clientsNamed,
  clientsReachedAt,
  findClients,
  findClientsByPhone,
  holdClient,
  holdClients,
  isRegisteredAs,
  readClient,
  registerClient,
} from './clients.js'
