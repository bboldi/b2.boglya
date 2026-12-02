import { TODAY, addDays } from './corpus.ts';

type Value = string | number | boolean | null;
type Expected = {
  values?: Record<string, Record<string, Value>>;
  settings?: Record<string, Value>;
  contexts?: Record<string, { variable: string; entity: string; first: string; field: string; records: number; viewerRecords?: number }>;
  rollups?: Record<string, Record<string, Value | undefined>>;
  lists?: Record<string, string[]>;
  totals?: Record<string, Record<string, Value>>;
  metrics?: Record<string, [value: Value, records: number, compare?: Value]>;
  charts?: Record<string, [label: string, value: Value, records: number][]>;
  heatmaps?: Record<string, { from: string; days: [offset: number, count: number][] }>;
};
const day = (offset: number) => addDays(TODAY, offset);

// Hand-calculated from seeds.json at NOW, in Europe/Budapest. Paths are View Key / Block index.
export const expected: Record<string, Expected> = {
  '01-family-budget': {
    settings: { currency: 'EUR' },
    rollups: {
      'category:groceries': { spent: '149.25', over: false }, 'category:home': { spent: '202.89', over: false },
      'category:kids': { spent: '35.00', over: false }, 'category:fun': { spent: '110.50', over: true },
    },
    lists: { 'limits/1': ['Fun'] },
    totals: { 'limits/1': { limit: '100.00', spent: '110.50' }, 'trend/1': { amount: '673.74' } },
    metrics: { 'month/0': ['497.64', 8, '176.10'], 'month/1': [8, 8], 'limits/2': [1, 1] },
    charts: {
      'month/2': [['Groceries', '149.25', 3], ['Home', '202.89', 2], ['Kids', '35.00', 1], ['Fun', '110.50', 2]],
      'month/3': [['contributor', '497.64', 8]],
      'trend/0': [['2026-10-01', '176.10', 2], ['2026-11-01', '497.64', 8]],
    },
  },
  '02-pantry': {
    rollups: { 'item:milk': { low: true }, 'item:eggs': { low: false }, 'item:tomato-sauce': { low: true } },
    metrics: { 'stock/1': [4, 4], 'shopping/0': [3, 3], 'expiring/0': [2, 2] },
    charts: { 'expiring/1': [['Fridge', 10, 4], ['Freezer', 2, 1], ['Pantry', 7, 3], ['Bathroom', 1, 1]] },
  },
  '03-health': {
    rollups: {
      'habit:walk-10k-steps': { week_count: 3, streak: 3 }, 'habit:no-sugar': { week_count: 1, streak: 1 },
      'habit:read-20-minutes': { week_count: 1, streak: 1 },
    },
    metrics: { 'today/0': [2, 2], 'training/0': [125, 3, 85], 'weight/0': ['81.4', 6], 'weight/1': ['81.65', 2] },
    charts: {
      'training/1': [['Run', 75, 2], ['Gym', 60, 1], ['Swim', 45, 1], ['Yoga', 30, 1], ['Bike', 90, 1]],
      'weight/2': [['2026-10-05', '83.6', 1], ['2026-10-12', '83.0', 1], ['2026-10-19', '82.8', 1],
        ['2026-10-26', '82.3', 1], ['2026-11-02', '81.9', 1], ['2026-11-09', '81.4', 1]],
    },
    heatmaps: { 'training/2': { from: '2026-05-18', days: [[-15, 1], [-12, 1], [-8, 1], [-5, 1], [-3, 1], [-2, 1], [0, 1]] } },
  },
  '04-reading': {
    values: { 'book:the-remains-of-the-day': { rating: 5 }, 'book:project-hail-mary': { rating: 4 }, 'book:the-silent-patient': { rating: 3 }, 'book:matilda': { rating: 5 } },
    metrics: { 'stats/0': [4, 4], 'stats/1': [1310, 4], 'stats/2': [4.25, 4] },
    charts: {
      'stats/3': [['2026-08-01', 1, 1], ['2026-09-01', 1, 1], ['2026-10-01', 1, 1], ['2026-11-01', 1, 1]],
      'stats/4': [['Novel', 1, 1], ['Crime', 1, 1], ['Sci-fi', 1, 1], ['Children', 1, 1]],
      'stats/5': [['contributor', 4, 4]],
    },
  },
  '05-maintenance': {
    rollups: {
      'asset:skoda-octavia': { last: day(-58), spent: '409.00', open: 1 },
      'asset:gas-boiler': { last: undefined, spent: '0.00', open: 1 },
      'asset:washing-machine': { last: undefined, spent: '0.00', open: 1 },
      'asset:lawn-mower': { last: day(-95), spent: '25.00', open: 0 },
    },
    lists: { 'assets/1': ['Gas boiler', 'Skoda Octavia', 'Washing machine'] },
    metrics: { 'costs/0': ['434.00', 3], 'costs/1': [3, 3], 'assets/2': [3, 3] },
    charts: { 'costs/2': [['Lawn mower', '25.00', 1], ['Skoda Octavia', '409.00', 2]] },
  },
  '06-crm': {
    values: {
      'client:kave-bar': { email: 'anna@kave.example', phone: '+36 (30) 123-4567' },
      'client:northwind': { email: 'tom@northwind.example', phone: '+44 20 7946 0958' },
      'client:varosi-muzeum': { email: 'kiss@muzeum.example', phone: '+36 1 234-5678' },
    },
    rollups: {
      'client:kave-bar': { unpaid: '1200.00', won: '1200.00', deals: 1 },
      'client:northwind': { unpaid: '1500.00', won: '0.00', deals: 1 },
      'client:varosi-muzeum': { unpaid: '0.00', won: '0.00', deals: 1 },
    },
    metrics: { 'pipeline/0': ['9700.00', 3], 'pipeline/1': ['1200.00', 1, '0.00'], 'invoices/0': ['2700.00', 2], 'clients/2': [2, 2] },
    lists: { 'clients/1': ['Northwind', 'Kávé Bár'] },
    charts: { 'invoices/1': [['2026-09-01', '900.00', 1], ['2026-10-01', '1500.00', 1], ['2026-11-01', '1200.00', 1]] },
  },
  '07-event': {
    contexts: {
      'events/1': { variable: 'event', entity: 'event', first: 'lili-s-7th-birthday', field: 'event', records: 5 },
      'events/2': { variable: 'event', entity: 'event', first: 'lili-s-7th-birthday', field: 'event', records: 3 },
      'money/2': { variable: 'event', entity: 'event', first: 'lili-s-7th-birthday', field: 'event', records: 3 },
    },
    rollups: {
      'event:lili-s-7th-birthday': { coming: 5, spent: '66.50', todo: 2 },
      'event:garden-party': { coming: 0, spent: '0.00', todo: 0 },
    },
    charts: { 'money/1': [['Food', '30.00', 1], ['Drinks', '14.00', 1], ['Decoration', '22.50', 1]] },
  },
  '08-chores': {
    rollups: {
      'kid:lili': { week: 4, money: '0.80', streak: 2 }, 'kid:bence': { week: 3, money: '0.90', streak: 1 },
      'kid:zoe': { week: 10, money: '5.00', streak: 3 },
    },
    charts: {
      'scores/0': [['Bence', 3, 1], ['Lili', 4, 3], ['Zoé', 10, 3]],
      'scores/1': [['2026-11-09', 17, 7]],
    },
    heatmaps: { 'scores/2': { from: '2026-08-24', days: [[-2, 1], [-1, 3], [0, 3]] } },
  },
  '09-plants': {
    rollups: {
      'plant:monstera': { last: day(-8), next: day(-1), thirsty: true },
      'plant:basil': { last: day(-1), next: day(1), thirsty: false },
      'plant:fern': { last: day(-2), next: day(2), thirsty: false },
      'plant:cactus': { last: day(-10), next: day(11), thirsty: false },
      'plant:pothos': { last: undefined, next: undefined, thirsty: true },
    },
    metrics: { 'today/0': [2, 2] },
    lists: { 'today/1': ['Monstera', 'Pothos'] },
    charts: { 'history/1': [['Basil', 2, 2], ['Cactus', 1, 1], ['Fern', 1, 1], ['Monstera', 1, 1]] },
    heatmaps: { 'history/0': { from: '2026-05-18', days: [[-15, 1], [-10, 1], [-8, 1], [-3, 1], [-2, 1], [-1, 1]] } },
  },
  '10-trip': {
    contexts: {
      'itinerary/0': { variable: 'trip', entity: 'trip', first: 'vienna-weekend', field: 'trip', records: 4 },
      'packing/1': { variable: 'trip', entity: 'trip', first: 'vienna-weekend', field: 'trip', records: 4, viewerRecords: 0 },
      'costs/3': { variable: 'trip', entity: 'trip', first: 'vienna-weekend', field: 'trip', records: 2 },
    },
    rollups: { 'trip:vienna-weekend': { cost: '207.60', unpacked: 2, days: 3 }, 'trip:lake-balaton': { cost: '0.00', unpacked: 0, days: 8 } },
    metrics: { 'costs/1': ['207.60', 2] },
    charts: { 'costs/2': [['contributor', '207.60', 2]] },
  },
};
