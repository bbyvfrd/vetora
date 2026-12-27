import { OpenAPIHono } from '@hono/zod-openapi'
import * as Sentry from '@sentry/node'
import { HTTPException } from 'hono/http-exception'
import { requestId } from 'hono/request-id'
import {
  clientAccountRoute,
  clientPaymentRoute,
  clientSearchRoute,
  fiscalReceiptRoute,
  getClientAccount,
  putClientPayment,
  putFiscalReceipt,
  putRefund,
  refundRoute,
  searchClients,
} from './http/accounts.js'
import {
  getVisitAdministrations,
  giveRoute,
  putAdministration,
  putSchedule,
  scheduleGivenRoute,
  visitAdministrationsRoute,
} from './http/administrations.js'
import {
  appointmentRoute,
  appointmentsRoute,
  bookRoute,
  cancelAppointmentRoute,
  confirmAppointmentRoute,
  getAppointment,
  getAppointments,
  getScheduleSetup,
  noShowRoute,
  planRoute,
  postCancelAppointment,
  postConfirmAppointment,
  postNoShow,
  putAppointment,
  putAppointmentType,
  putPlan,
  putRoom,
  saveAppointmentTypeRoute,
  saveRoomRoute,
  scheduleSetupRoute,
} from './http/appointments.js'
import {
  checkInRoute,
  getQueue,
  leaveRoute,
  postLeave,
  putArrival,
  putArrivalWeight,
  queueRoute,
  weighRoute,
} from './http/arrivals.js'
import {
  getSession,
  getSessionRoute,
  signIn,
  signInCode,
  signInCodeRoute,
  signInRoute,
  signOut,
  signOutRoute,
} from './http/auth.js'
import { clientDetailsRoute, clientRecordRoute, getClientRecord, putClientDetails } from './http/clients.js'
import {
  controlledDrugsRoute,
  drugRegisterRoute,
  getControlledDrugs,
  getDrugRegister,
} from './http/controlled-drugs.js'
import { dashboardRoute, getDashboard, getRevenue, revenueRoute } from './http/dashboard.js'
import { dispenseRoute, getUsableLots, putDispense, usableLotsRoute } from './http/dispenses.js'
import {
  documentContentsRoute,
  documentLinkRoute,
  documentsRoute,
  getDocumentLink,
  getDocuments,
  issueDocumentRoute,
  postDocument,
  postDocumentContents,
} from './http/documents.js'
import {
  changeRecheckRoute,
  dueListRoute,
  getDueList,
  getRecheck,
  markDueRoute,
  putDueMark,
  putRecheck,
  recheckRoute,
} from './http/due.js'
import type { Env } from './http/env.js'
import { eventsRoute, getEvents } from './http/events.js'
import {
  attachFileRoute,
  fileLinkRoute,
  filesRoute,
  getFileLink,
  getFiles,
  postRemoveFile,
  putFile,
  removeFileRoute,
} from './http/files.js'
import { healthRoute } from './http/health.js'
import {
  closeImportsRoute,
  getImports,
  importClientsRoute,
  importDebtsRoute,
  importsRoute,
  postClientPreview,
  postCloseImports,
  postDebtPreview,
  postRevertImport,
  previewClientsRoute,
  previewDebtsRoute,
  putClientImport,
  putDebtImport,
  revertImportRoute,
} from './http/imports.js'
import {
  addLineRoute,
  clientRoute,
  correctRoute,
  createInvoiceRoute,
  getInvoice,
  getServices,
  getVisitInvoice,
  invoiceDiscountRoute,
  invoiceRoute,
  issueRoute,
  lineDiscountRoute,
  postCorrect,
  postIssue,
  postRemoveLine,
  putClient,
  putInvoice,
  putInvoiceDiscount,
  putLine,
  putLineDiscount,
  putQuantity,
  quantityRoute,
  removeLineRoute,
  servicesRoute,
  visitInvoiceRoute,
} from './http/invoices.js'
import { getLockPeople, lockPeopleRoute, lockRoute, postUnlock, putLock, unlockRoute } from './http/lock.js'
import { getMe, languageRoute, meRoute, putLanguage } from './http/me.js'
import { requestLogger } from './http/middleware.js'
import {
  getLastWeight,
  getVisitObservations,
  lastWeightRoute,
  putObservation,
  recordObservationRoute,
  visitObservationsRoute,
} from './http/observations.js'
import {
  confirmTwoFactorRoute,
  passwordRoute,
  pinRoute,
  postConfirmTwoFactor,
  postRemovePin,
  postTwoFactor,
  putPassword,
  putPin,
  removePinRoute,
  twoFactorRoute,
} from './http/own-login.js'
import {
  addProblemRoute,
  changeProblemRoute,
  clearAlertRoute,
  getPatient,
  newOwnerRoute,
  patientDetailsRoute,
  patientLifeRoute,
  patientRoute,
  patientSearchRoute,
  postClearAlert,
  putAlert,
  putOwner,
  putPatientDetails,
  putPatientLife,
  putProblem,
  putProblemEntry,
  searchPatients,
  setAlertRoute,
} from './http/patients.js'
import { clientDebtRoute, getClientDebt, putPayment, takePaymentRoute } from './http/payments.js'
import {
  addPrescriptionLineRoute,
  cancelPrescriptionRoute,
  createPrescriptionRoute,
  doseBasisRoute,
  getDoseBasis,
  getProducts,
  getVisitPrescriptions,
  issuePrescriptionRoute,
  lineDirectionsRoute,
  postCancelPrescription,
  postIssuePrescription,
  postRemovePrescriptionLine,
  productsRoute,
  putLineDirections,
  putPrescription,
  putPrescriptionLine,
  removePrescriptionLineRoute,
  visitPrescriptionsRoute,
} from './http/prescriptions.js'
import {
  addProtocolRoute,
  changeProtocolRoute,
  getPatientPreventive,
  getProtocols,
  patientPreventiveRoute,
  postTakeOff,
  protocolsRoute,
  putElsewhere,
  putProtocol,
  putProtocolEntry,
  recordElsewhereRoute,
  takeOffRoute,
} from './http/preventive.js'
import {
  addProductRoute,
  addServiceRoute,
  changeProductRoute,
  changeServiceRoute,
  getListedProducts,
  getListedServices,
  listedProductsRoute,
  listedServicesRoute,
  putProduct,
  putProductDetails,
  putService,
  putServiceDetails,
} from './http/price-list.js'
import {
  breedRoute,
  getSpecies,
  lookUpClients,
  lookupRoute,
  putBreed,
  putRegistration,
  registrationRoute,
  speciesRoute,
} from './http/registration.js'
import {
  discardRoute,
  getInvoicePayments,
  getSaleProducts,
  getSales,
  invoicePaymentsRoute,
  postDiscard,
  putSaleRefund,
  saleProductsRoute,
  saleRefundRoute,
  salesRoute,
} from './http/sales.js'
import {
  addBranchRoute,
  changeBranchRoute,
  changeSettingsRoute,
  deleteLogo,
  getLogo,
  getSettings,
  logoRoute,
  putBranch,
  putBranchDetails,
  putLogo,
  putSettings,
  removeLogoRoute,
  setLogoRoute,
  settingsRoute,
} from './http/settings.js'
import {
  addStaffRoute,
  changeStaffRoute,
  getStaff,
  loginActRoute,
  postLoginAct,
  postStaffPassword,
  putStaff,
  putStaffDetails,
  resetStaffPasswordRoute,
  staffRoute,
} from './http/staff.js'
import {
  getProductStock,
  getStock,
  productStockRoute,
  putDelivery,
  receiveDeliveryRoute,
  stockRoute,
} from './http/stock.js'
import {
  closeCountRoute,
  getStockCount,
  getStockPlaces,
  openCountRoute,
  postCountClose,
  putCounted,
  putStockCount,
  putStockPlace,
  putTransfer,
  putWriteOff,
  saveCountedRoute,
  saveStockPlaceRoute,
  stockCountRoute,
  stockPlacesRoute,
  transferRoute,
  writeOffRoute,
} from './http/stock-control.js'
import { closeDayRoute, getTill, putDayClose, tillRoute } from './http/till.js'
import {
  addDiagnosisRoute,
  amendRoute,
  postRemoveDiagnosis,
  putAmendment,
  putDiagnosis,
  removeDiagnosisRoute,
} from './http/visit-record.js'
import {
  cancelRoute,
  completeRoute,
  getVisit,
  getVisitsToday,
  noteRoute,
  postCancel,
  postComplete,
  putNote,
  putVisit,
  startVisitRoute,
  visitRoute,
  visitsTodayRoute,
} from './http/visits.js'
import { isUnstorableText, ruleOf } from './platform/db/errors.js'
import { checkDatabase } from './platform/db/index.js'
import { log, scrubError } from './platform/log.js'
import { problem, ruleProblem } from './platform/problem.js'

export const version = process.env.KAMAL_VERSION ?? 'dev'

export const openApiInfo = {
  openapi: '3.1.0',
  info: {
    title: 'vetora API',
    version,
    description:
      'The API behind the clinic web app and, later, the pet owner app. Routes are declared with zod schemas from packages/contracts.',
  },
} as const

export const app = new OpenAPIHono<Env>({
  defaultHook: (result, c) => {
    if (!result.success) {
      return problem(c, 400, 'Validation failed', { errors: result.error.issues })
    }
    return undefined
  },
})

app.use('*', requestId())
app.use('*', requestLogger)

/** Liveness for kamal-proxy and the uptime check: cheap, no database (spec 0001, "Runtime and deployment topology"). */
app.get('/up', (c) => c.text('OK'))

app.openapi(healthRoute, async (c) => {
  const database = await checkDatabase()
  if (database !== 'ok') {
    return problem(c, 503, 'Database unavailable')
  }
  return c.json({ status: 'ok' as const, version, database, time: new Date().toISOString() }, 200)
})

// The Better Auth routes the allowlist lets through (src/http/auth.ts); the rest of /api/auth is the 404 below.
app.openapi(signInRoute, signIn)
app.openapi(signInCodeRoute, signInCode)
app.openapi(signOutRoute, signOut)
app.openapi(getSessionRoute, getSession)

app.openapi(meRoute, getMe)
app.openapi(languageRoute, putLanguage)
app.openapi(passwordRoute, putPassword)
app.openapi(twoFactorRoute, postTwoFactor)
app.openapi(confirmTwoFactorRoute, postConfirmTwoFactor)
app.openapi(pinRoute, putPin)
app.openapi(removePinRoute, postRemovePin)

// The lock on a shared computer (src/http/lock.ts): all but signing out that answers while it is locked.
app.openapi(lockRoute, putLock)
app.openapi(lockPeopleRoute, getLockPeople)
app.openapi(unlockRoute, postUnlock)

// The practice routes, each behind the request context with its action (src/http/practice-context.ts).
app.openapi(settingsRoute, getSettings)
app.openapi(changeSettingsRoute, putSettings)
app.openapi(logoRoute, getLogo)
app.openapi(setLogoRoute, putLogo)
app.openapi(removeLogoRoute, deleteLogo)
app.openapi(addBranchRoute, putBranch)
app.openapi(changeBranchRoute, putBranchDetails)
app.openapi(listedServicesRoute, getListedServices)
app.openapi(addServiceRoute, putService)
app.openapi(changeServiceRoute, putServiceDetails)
app.openapi(listedProductsRoute, getListedProducts)
app.openapi(addProductRoute, putProduct)
app.openapi(changeProductRoute, putProductDetails)
app.openapi(importsRoute, getImports)
app.openapi(previewClientsRoute, postClientPreview)
app.openapi(previewDebtsRoute, postDebtPreview)
app.openapi(importClientsRoute, putClientImport)
app.openapi(importDebtsRoute, putDebtImport)
app.openapi(revertImportRoute, postRevertImport)
app.openapi(closeImportsRoute, postCloseImports)
app.openapi(staffRoute, getStaff)
app.openapi(addStaffRoute, putStaff)
app.openapi(changeStaffRoute, putStaffDetails)
app.openapi(resetStaffPasswordRoute, postStaffPassword)
app.openapi(loginActRoute, postLoginAct)
app.openapi(speciesRoute, getSpecies)
app.openapi(breedRoute, putBreed)
app.openapi(lookupRoute, lookUpClients)
app.openapi(registrationRoute, putRegistration)
app.openapi(startVisitRoute, putVisit)
app.openapi(visitRoute, getVisit)
app.openapi(noteRoute, putNote)
app.openapi(completeRoute, postComplete)
app.openapi(cancelRoute, postCancel)
app.openapi(visitsTodayRoute, getVisitsToday)
app.openapi(addDiagnosisRoute, putDiagnosis)
app.openapi(removeDiagnosisRoute, postRemoveDiagnosis)
app.openapi(amendRoute, putAmendment)
app.openapi(documentContentsRoute, postDocumentContents)
app.openapi(issueDocumentRoute, postDocument)
app.openapi(documentsRoute, getDocuments)
app.openapi(documentLinkRoute, getDocumentLink)
app.openapi(filesRoute, getFiles)
app.openapi(attachFileRoute, putFile)
app.openapi(fileLinkRoute, getFileLink)
app.openapi(removeFileRoute, postRemoveFile)
app.openapi(recordObservationRoute, putObservation)
app.openapi(visitObservationsRoute, getVisitObservations)
app.openapi(lastWeightRoute, getLastWeight)
app.openapi(scheduleSetupRoute, getScheduleSetup)
app.openapi(saveRoomRoute, putRoom)
app.openapi(saveAppointmentTypeRoute, putAppointmentType)
app.openapi(appointmentsRoute, getAppointments)
app.openapi(appointmentRoute, getAppointment)
app.openapi(bookRoute, putAppointment)
app.openapi(planRoute, putPlan)
app.openapi(confirmAppointmentRoute, postConfirmAppointment)
app.openapi(cancelAppointmentRoute, postCancelAppointment)
app.openapi(noShowRoute, postNoShow)
app.openapi(queueRoute, getQueue)
app.openapi(checkInRoute, putArrival)
app.openapi(leaveRoute, postLeave)
app.openapi(weighRoute, putArrivalWeight)
app.openapi(eventsRoute, getEvents)
app.openapi(servicesRoute, getServices)
app.openapi(visitInvoiceRoute, getVisitInvoice)
app.openapi(createInvoiceRoute, putInvoice)
app.openapi(addLineRoute, putLine)
app.openapi(quantityRoute, putQuantity)
app.openapi(lineDiscountRoute, putLineDiscount)
app.openapi(invoiceDiscountRoute, putInvoiceDiscount)
app.openapi(removeLineRoute, postRemoveLine)
app.openapi(issueRoute, postIssue)
app.openapi(invoiceRoute, getInvoice)
app.openapi(clientRoute, putClient)
app.openapi(saleProductsRoute, getSaleProducts)
app.openapi(salesRoute, getSales)
app.openapi(invoicePaymentsRoute, getInvoicePayments)
app.openapi(saleRefundRoute, putSaleRefund)
app.openapi(discardRoute, postDiscard)
app.openapi(correctRoute, postCorrect)
app.openapi(clientDebtRoute, getClientDebt)
app.openapi(takePaymentRoute, putPayment)
app.openapi(clientSearchRoute, searchClients)
app.openapi(clientRecordRoute, getClientRecord)
app.openapi(clientDetailsRoute, putClientDetails)
app.openapi(patientSearchRoute, searchPatients)
app.openapi(patientRoute, getPatient)
app.openapi(patientDetailsRoute, putPatientDetails)
app.openapi(patientLifeRoute, putPatientLife)
app.openapi(patientPreventiveRoute, getPatientPreventive)
app.openapi(recordElsewhereRoute, putElsewhere)
app.openapi(takeOffRoute, postTakeOff)
app.openapi(dueListRoute, getDueList)
app.openapi(markDueRoute, putDueMark)
app.openapi(recheckRoute, getRecheck)
app.openapi(changeRecheckRoute, putRecheck)
app.openapi(protocolsRoute, getProtocols)
app.openapi(addProtocolRoute, putProtocol)
app.openapi(changeProtocolRoute, putProtocolEntry)
app.openapi(newOwnerRoute, putOwner)
app.openapi(addProblemRoute, putProblem)
app.openapi(changeProblemRoute, putProblemEntry)
app.openapi(setAlertRoute, putAlert)
app.openapi(clearAlertRoute, postClearAlert)
app.openapi(clientAccountRoute, getClientAccount)
app.openapi(clientPaymentRoute, putClientPayment)
app.openapi(fiscalReceiptRoute, putFiscalReceipt)
app.openapi(refundRoute, putRefund)
app.openapi(tillRoute, getTill)
app.openapi(closeDayRoute, putDayClose)
app.openapi(dashboardRoute, getDashboard)
app.openapi(revenueRoute, getRevenue)
app.openapi(stockRoute, getStock)
app.openapi(productStockRoute, getProductStock)
app.openapi(stockPlacesRoute, getStockPlaces)
app.openapi(receiveDeliveryRoute, putDelivery)
app.openapi(saveStockPlaceRoute, putStockPlace)
app.openapi(writeOffRoute, putWriteOff)
app.openapi(transferRoute, putTransfer)
app.openapi(openCountRoute, putStockCount)
app.openapi(stockCountRoute, getStockCount)
app.openapi(saveCountedRoute, putCounted)
app.openapi(closeCountRoute, postCountClose)
app.openapi(productsRoute, getProducts)
app.openapi(doseBasisRoute, getDoseBasis)
app.openapi(visitPrescriptionsRoute, getVisitPrescriptions)
app.openapi(createPrescriptionRoute, putPrescription)
app.openapi(addPrescriptionLineRoute, putPrescriptionLine)
app.openapi(lineDirectionsRoute, putLineDirections)
app.openapi(removePrescriptionLineRoute, postRemovePrescriptionLine)
app.openapi(issuePrescriptionRoute, postIssuePrescription)
app.openapi(cancelPrescriptionRoute, postCancelPrescription)
app.openapi(usableLotsRoute, getUsableLots)
app.openapi(dispenseRoute, putDispense)
app.openapi(visitAdministrationsRoute, getVisitAdministrations)
app.openapi(giveRoute, putAdministration)
app.openapi(scheduleGivenRoute, putSchedule)
app.openapi(controlledDrugsRoute, getControlledDrugs)
app.openapi(drugRegisterRoute, getDrugRegister)

app.doc31('/api/openapi.json', openApiInfo)

app.notFound((c) => problem(c, 404, 'Not found'))

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return problem(c, error.status, error.message || 'Request failed')
  }
  // A rule the database enforces refused the request: an answer, not a fault (the request context rolls it back).
  const rule = ruleOf(error)
  if (rule) return ruleProblem(c, rule)
  if (isUnstorableText(error)) return problem(c, 400, 'Text holds a character that cannot be stored')
  scrubError(error)
  log.error({ err: error, requestId: c.get('requestId') }, 'unhandled error')
  Sentry.captureException(error)
  return problem(c, 500, 'Internal server error')
})
