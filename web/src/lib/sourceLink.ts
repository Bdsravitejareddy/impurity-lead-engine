// Evidence links a person can open. openFDA API links show raw JSON; a
// Drugs@FDA application has a readable page instead.
export function sourceLink(url: string | null | undefined): string {
  const value = String(url || '')
  const app = /api\.fda\.gov\/drug\/drugsfda\.json\?search=application_number:%?2?2?(?:ANDA|NDA|BLA)?0*(\d{3,7})/i.exec(value)
  if (app) return `https://www.accessdata.fda.gov/scripts/cder/daf/index.cfm?event=overview.process&ApplNo=${app[1].padStart(6, '0')}`
  return value
}
