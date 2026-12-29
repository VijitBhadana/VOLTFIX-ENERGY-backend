// Turns raw first-party events into the numbers a product owner actually looks at.
// Pure function over an array of events, so it is unit-testable and independent of the database.

export interface AnalyticsEvent {
  name: string;
  path: string;
  sid: string;
  props?: Record<string, string | number | boolean> | null;
  device: string;
  createdAt: Date | string;
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const p75 = (arr: number[]) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.75) - 1)];
};

// Google's "good" thresholds, to rate the p75 of each Core Web Vital.
const VITAL_LIMITS: Record<string, [number, number]> = {
  LCP: [2500, 4000],
  INP: [200, 500],
  CLS: [100, 250], // ×1000
  FCP: [1800, 3000],
  TTFB: [800, 1800],
};
const rate = (name: string, v: number | null) => {
  const l = VITAL_LIMITS[name];
  return !l || v == null ? null : v <= l[0] ? 'good' : v <= l[1] ? 'needs-improvement' : 'poor';
};

export function summarize(events: AnalyticsEvent[], { days = 7 } = {}) {
  const byName: Record<string, number> = {};
  const sessions = new Set<string>();
  const pages: Record<string, number> = {};
  const daily: Record<string, { date: string; pageviews: number; sessions: Set<string>; leads: number }> = {};
  const sources: Record<string, Set<string>> = {};
  const devices: Record<string, Set<string>> = {};
  const sidsByName: Record<string, Set<string>> = {};
  const sidsBy = (n: string) => (sidsByName[n] ||= new Set());
  const vitals: Record<string, number[]> = {};
  const services: Record<string, number> = {};
  const errors: Record<string, number> = {};

  for (const e of events) {
    const props = e.props || {};
    byName[e.name] = (byName[e.name] || 0) + 1;
    sessions.add(e.sid);
    sidsBy(e.name).add(e.sid);
    const day = new Date(e.createdAt).toISOString().slice(0, 10);
    const d = (daily[day] ||= { date: day, pageviews: 0, sessions: new Set(), leads: 0 });
    d.sessions.add(e.sid);
    if (e.name === 'pageview') {
      d.pageviews++;
      pages[e.path] = (pages[e.path] || 0) + 1;
      if (props.source) {
        const k = `${props.source}${props.medium ? ' / ' + props.medium : ''}`;
        (sources[k] ||= new Set()).add(e.sid);
      }
      (devices[e.device] ||= new Set()).add(e.sid);
    }
    if (e.name === 'booking_submitted' || e.name === 'electrician_applied') {
      d.leads++;
      if (props.service) services[String(props.service)] = (services[String(props.service)] || 0) + 1;
    }
    if (e.name === 'web_vital' && typeof props.value === 'number') (vitals[String(props.metric)] ||= []).push(props.value);
    if (e.name === 'js_error') {
      const m = String(props.message || 'unknown').slice(0, 120);
      errors[m] = (errors[m] || 0) + 1;
    }
  }

  const s = (n: string) => sidsBy(n).size;
  const funnel = (steps: Array<[string, string]>) =>
    steps.map(([label, ev], i) => ({
      step: label,
      event: ev,
      sessions: s(ev),
      fromPrevious: i ? pct(s(ev), s(steps[i - 1][1])) : null,
      fromTop: pct(s(ev), s(steps[0][1])),
    }));

  return {
    windowDays: days,
    totals: {
      events: events.length,
      sessions: sessions.size,
      pageviews: byName.pageview || 0,
      leads: (byName.booking_submitted || 0) + (byName.electrician_applied || 0),
    },
    conversion: {
      // sessions that submitted a lead ÷ all sessions
      sessionToLeadPct: pct(new Set([...sidsBy('booking_submitted'), ...sidsBy('electrician_applied')]).size, sessions.size),
    },
    funnels: {
      customerBooking: funnel([
        ['Visited site', 'pageview'],
        ['Started booking form', 'booking_started'],
        ['Submitted booking', 'booking_submitted'],
      ]),
      calculatorToBooking: funnel([
        ['Started calculator', 'calculator_started'],
        ['Got a plan', 'calculator_completed'],
        ['Clicked "Book a survey"', 'calculator_book_click'],
      ]),
      electricianSignup: funnel([
        ['Started application', 'electrician_started'],
        ['Submitted application', 'electrician_applied'],
      ]),
      installerComparison: funnel([
        ['Changed sort / picked installers', 'compare_select'],
        ['Clicked "Get a quote"', 'quote_click'],
      ]),
    },
    daily: Object.values(daily)
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .map((d) => ({ date: d.date, pageviews: d.pageviews, sessions: d.sessions.size, leads: d.leads })),
    topPages: Object.entries(pages)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([path, views]) => ({ path, views })),
    trafficSources: Object.entries(sources)
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, 10)
      .map(([source, set]) => ({ source, sessions: set.size })),
    devices: Object.fromEntries(Object.entries(devices).map(([k, v]) => [k, v.size])),
    topServices: Object.entries(services)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([service, leads]) => ({ service, leads })),
    webVitalsP75: Object.fromEntries(
      Object.entries(vitals).map(([m, a]) => {
        const v = p75(a);
        return [m, { p75: v, samples: a.length, rating: rate(m, v) }];
      }),
    ),
    topErrors: Object.entries(errors)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([message, count]) => ({ message, count })),
    eventCounts: byName,
  };
}
