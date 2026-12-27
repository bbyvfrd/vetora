/**
 * The public interface of the Identity & Access module (spec 0001, "Repository layout"): the staff service, through
 * which every login and every membership of a practice is made (spec #18, "Identity and access").
 */
export { addBranch, branchNames, changeBranch, changeClinic, clinicSettings } from './clinic.js'
export {
  activeStaffMember,
  addStaff,
  type ResetInput,
  resetInput,
  resetStaffPassword,
  resetTwoFactor,
  resetTwoFactorInput,
  type StaffInput,
  type StaffOutcome,
  staffInput,
  type UnlockInput,
  unlockInput,
  unlockLogin,
} from './staff.js'
export {
  actOnLogin,
  addColleague,
  changeColleague,
  resetColleaguePassword,
  staffOfPractice,
} from './staff-screen.js'
