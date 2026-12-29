import { AnalyticsEvent, summarize } from '../../src/analytics/analytics-summary';

const t = (d: string) => new Date(`2026-10-${d}T10:00:00Z`);
const ev = (name: string, sid: string, extra: Partial<AnalyticsEvent> = {}): AnalyticsEvent => ({
  name,
  sid,
  path: '/',
  props: {},
  device: 'mobile',
  createdAt: t('01'),
  ...extra,
});

describe('analytics summary', () => {
  test('funnel counts unique sessions and step conversion', () => {
    const events = [
      ev('pageview', 'a'),
      ev('pageview', 'b'),
      ev('pageview', 'c'),
      ev('pageview', 'd'),
      ev('booking_started', 'a'),
      ev('booking_started', 'a'),
      ev('booking_started', 'b'),
      ev('booking_submitted', 'a', { props: { service: 'Solar AMC' } }),
    ];
    const r = summarize(events);
    const f = r.funnels.customerBooking;
    expect(f.map((s) => s.sessions)).toEqual([4, 2, 1]);
    expect(f[1].fromPrevious).toBe(50);
    expect(f[2].fromTop).toBe(25);
    expect(r.totals.leads).toBe(1);
    expect(r.conversion.sessionToLeadPct).toBe(25);
    expect(r.topServices).toEqual([{ service: 'Solar AMC', leads: 1 }]);
  });

  test('web vitals p75 is rated against Google thresholds', () => {
    const vitals = [1000, 2000, 2400, 3000].map((v, i) => ev('web_vital', 's' + i, { props: { metric: 'LCP', value: v } }));
    const r = summarize(vitals);
    expect(r.webVitalsP75.LCP.p75).toBe(2400);
    expect(r.webVitalsP75.LCP.rating).toBe('good');
  });

  test('empty input is safe', () => {
    const r = summarize([]);
    expect(r.totals.sessions).toBe(0);
    expect(r.conversion.sessionToLeadPct).toBeNull();
    expect(r.daily).toEqual([]);
  });

  test('daily series groups by day and sorts ascending', () => {
    const r = summarize([ev('pageview', 'a', { createdAt: t('03') }), ev('pageview', 'a', { createdAt: t('01') }), ev('pageview', 'b', { createdAt: t('01') })]);
    expect(r.daily.map((d) => [d.date, d.pageviews, d.sessions])).toEqual([
      ['2026-10-01', 2, 2],
      ['2026-10-03', 1, 1],
    ]);
  });

  test('null props from the database are tolerated', () => {
    expect(() => summarize([ev('pageview', 'a', { props: null })])).not.toThrow();
  });
});
