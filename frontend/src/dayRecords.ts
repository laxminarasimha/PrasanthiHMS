import type { LabStage } from './types'

export type DayLab = { id: number; order_no: string; at: string; from_pad: boolean; tests: { name: string; stage: LabStage; outside: boolean; abnormal: number }[] }
export type DaySale = { id: number; bill_no: string; at: string; from_prescription: boolean; medicines: { name: string; quantity: number }[] }
export type EarlierDay = { day: string; doctors: string[]; written: boolean; lab: DayLab[]; pharmacy: DaySale[] }
/**
 * What the lab and the pharmacy did for the patient on the day of the visit, and on the days before it. The server
 * joins them to the visit by the patient and the day, so a visit written on paper still has its tests and medicines.
 */
export type DayRecords = { day: string; lab: DayLab[]; pharmacy: DaySale[]; earlier: EarlierDay[] }

/** An answer that is not the day's records (a server a release behind, say) is "nothing", never a broken pad. */
export const readDayRecords = (data: unknown): DayRecords | null => {
  const d = data as DayRecords | null
  return d && Array.isArray(d.lab) && Array.isArray(d.pharmacy) && Array.isArray(d.earlier) ? d : null
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
/** Every medicine on the bills, once: bought on two bills, the counts are added. */
export const boughtOn = (sales: DaySale[]) =>
  sales
    .reduce<{ name: string; quantity: number }[]>((all, sale) => {
      sale.medicines.forEach((m) => {
        const had = all.find((a) => sameName(a.name, m.name))
        if (had) had.quantity += m.quantity
        else all.push({ ...m })
      })
      return all
    }, [])
