import { describe, expect, it } from 'vitest'
import { buildPitchKit } from '../lib/pitchKit'

const now = new Date('2026-11-23T00:00:00Z')

describe('pitch kit', () => {
  it('leads with a recent impurity recall and quotes its reason', () => {
    const kit = buildPitchKit('Hikma', 'Ciprofloxacin', [
      { signal_type: 'regulatory_application', event_date: '2025-01-10', source_type: 'regulatory' },
      { signal_type: 'impurity_recall', event_date: '2026-10-20', source_type: 'recall',
        evidence_text: 'FDA recall D-0166-2027: Ciprofloxacin Tablets. Reason: CGMP Deviations: N-nitroso-ciprofloxacin results above the FDA recommended interim control limit.' },
    ], now)
    expect(kit.lead_signal).toBe('impurity_recall')
    expect(kit.personalization_hook).toBe("Hikma's Ciprofloxacin was recalled in October 2026 for N-nitroso-ciprofloxacin above the FDA recommended interim control limit.")
    expect(kit.discovery_question).toBe('Is N-nitroso-ciprofloxacin already in hand as a characterised standard, with a confirmatory method for releasing new batches?')
    expect(kit.why_now).toContain('34 days ago')
    expect(kit.value_hypothesis).toMatch(/root cause/)
  })

  it('ranks impurity evidence above filing context and dates the hook', () => {
    const kit = buildPitchKit('Cipla', 'Ledipasvir', [
      { signal_type: 'phase_iii', event_date: '2026-02-01', source_type: 'trial' },
      { signal_type: 'degradation_product', event_date: '2024-03-02', source_type: 'publication' },
    ], now)
    expect(kit.lead_signal).toBe('degradation_product')
    expect(kit.personalization_hook).toBe("Cipla's Ledipasvir shows degradation product work (publication, March 2024).")
    expect(kit.why_now).toContain('within the last year')
  })

  it('says no trigger is established when evidence is old or missing', () => {
    expect(buildPitchKit('Bayer', 'Darolutamide', [{ signal_type: 'stability', event_date: '2021-02-01', source_type: 'patent' }], now).why_now)
      .toContain('no current trigger')
    const empty = buildPitchKit('Bayer', 'Darolutamide', [], now)
    expect(empty.lead_signal).toBeNull()
    expect(empty.why_now).toBeNull()
    expect(empty.discovery_question).toContain('Darolutamide')
  })

  it('quotes a recent company announcement as the hook', () => {
    const kit = buildPitchKit('Example Pharma', 'Ciprofloxacin', [
      { signal_type: 'regulatory_application', event_date: '2019-01-10', source_type: 'regulatory' },
      { signal_type: 'company_announcement', event_date: '2026-10-15', source_type: 'news',
        evidence_text: 'Example Pharma receives USFDA final approval for Ciprofloxacin Tablets. Mumbai, 15 October 2026.' },
    ], now)
    expect(kit.lead_signal).toBe('company_announcement')
    expect(kit.personalization_hook).toBe('Example Pharma announced "Example Pharma receives USFDA final approval for Ciprofloxacin Tablets" (October 2026).')
    expect(kit.why_now).toContain('39 days ago')
  })

  it('writes capitalised FDA names as prose and names the failing impurity', () => {
    const recall = (reason: string) => [{ signal_type: 'impurity_recall', event_date: '2026-11-15', source_type: 'recall',
      evidence_text: `FDA recall D-0202-2027: Prazosin Hydrochloride Capsules, USP, 2 mg. Reason: ${reason}` }]
    const kit = buildPitchKit('GRANULES', 'PRAZOSIN HYDROCHLORIDE', recall('CGMP Deviations; presence of Nitrosamine Drug Substance Related Impurity (NDSRI), N-nitroso-prazosin Impurity C, above the FDA acceptable intake limit.'), now)
    expect(kit.personalization_hook).toBe("Granules' prazosin hydrochloride was recalled in November 2026 for N-nitroso-prazosin Impurity C above the FDA acceptable intake limit.")
    expect(kit.value_hypothesis).toMatch(/^N-nitroso-prazosin Impurity C as a characterised reference standard/)
    expect(buildPitchKit('ZYDUS LIFESCIENCES', 'MIRABEGRON', recall('CGMP: Due to Out of Specification (OOS) result for N-Nitroso Mirabegron impurity.'), now).personalization_hook)
      .toBe("Zydus Lifesciences' mirabegron was recalled in November 2026 for N-nitroso-mirabegron out of specification.")
    const generic = buildPitchKit('ZYDUS LIFESCIENCES', 'NELARABINE', recall('Failed Impurities/Degradation Specifications.'), now)
    expect(generic.personalization_hook).toBe("Zydus Lifesciences' nelarabine was recalled in November 2026 for failed impurity/degradation specifications.")
    expect(generic.discovery_question).toMatch(/still open from that investigation/)
  })
})
