import { describe, it, expect } from 'vitest';
import { scoreUnderstanding } from './evalScore.js';

const customers = [{ id: 'c1', name: 'Selvi' }, { id: 'c2', name: 'Ravi' }];
const expected = { intent: 'credit', customer: 'Selvi', amount: 120 };
const heard = (patch) => scoreUnderstanding(expected, null, customers, { intent: 'credit', amount: 120, confidence: 0.9, ...patch });

describe('silent wrong saves', () => {
  it('counts a confident entry on the wrong account', () => {
    expect(heard({ customer_id: 'c2' })).toMatchObject({ exact: false, silentWrong: true });
  });
  it('does not count one with no known customer, because the app asks who', () => {
    expect(heard({})).toMatchObject({ exact: false, silentWrong: false });
    expect(heard({ customer_name: 'Pramila' })).toMatchObject({ exact: false, silentWrong: false });
  });
  it('still counts a wrong cash sale, which never has a name', () => {
    expect(heard({ intent: 'cash_sale' })).toMatchObject({ exact: false, silentWrong: true });
  });
});
