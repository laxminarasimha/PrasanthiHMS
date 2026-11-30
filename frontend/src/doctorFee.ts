import type { Service } from './types'

/**
 * Whether a service is a consultation: something a doctor gives at a visit. It is billed only as part of a visit to a
 * doctor, never as a loose line on a bill, so the patient is on the doctor's list and the visit is counted.
 */
export const isConsultation = (service: Service) => service.type === 'appointment'

/**
 * The consultations a doctor's visit may be billed with. A doctor with a fee of their own is billed that, and only
 * that: the hospital's shared consultations are for a doctor who has none yet. Never another doctor's.
 */
export function offeredTo(services: Service[], doctorId: string): Service[] {
  const fit = services.filter((s) => isConsultation(s) && s.is_active !== false)
  const own = fit.filter((s) => s.doctor_id && String(s.doctor_id) === doctorId)
  return own.length > 0 ? own : fit.filter((s) => !s.doctor_id)
}

/**
 * The service put in by itself when a doctor is chosen: the one marked as the doctor's usual consultation, else the
 * first of the doctor's own. A doctor with none of their own gets the hospital's shared consultation when there is
 * just the one; with several, nothing, and the desk chooses from the list.
 */
export function usualService(services: Service[], doctorId: string): Service | undefined {
  if (!doctorId) return undefined
  const offered = offeredTo(services, doctorId)
  const own = offered.filter((s) => s.doctor_id)
  return own.find((s) => s.is_doctor_fee) ?? own[0] ?? (offered.length === 1 ? offered[0] : undefined)
}
