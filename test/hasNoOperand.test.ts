import { describe, expect, test } from 'bun:test';
import { DateOperator, hasNoOperand, Operator } from '../index';

describe('hasNoOperand', () => {
  test('field rules: null sentinel stays false, operand/range/null-offset return true', () => {
    expect(hasNoOperand({ operator: Operator.equals }, null)).toBe(false);
    expect(hasNoOperand({ operator: Operator.notEquals }, null)).toBe(false);
    expect(hasNoOperand({ operator: Operator.equals }, 5)).toBe(false);
    expect(hasNoOperand({ operator: Operator.equals, offset: { value: 1 } }, 5)).toBe(false);

    expect(hasNoOperand({ operator: Operator.equals, offset: { value: null } }, 5)).toBe(true);
    expect(hasNoOperand({ operator: Operator.equals, offset: { value: 1 } }, null)).toBe(true);
    expect(hasNoOperand({ operator: Operator.greaterThan }, null)).toBe(true);
    expect(hasNoOperand({ operator: Operator.in }, undefined)).toBe(true);
    expect(hasNoOperand({ operator: Operator.between }, [1, null])).toBe(true);
    expect(hasNoOperand({ operator: Operator.between }, [1, 5])).toBe(false);
  });

  test('date rules: missing operand, partial-null range, and null offset return true', () => {
    expect(hasNoOperand({ dateOperator: DateOperator.after }, null)).toBe(true);
    expect(hasNoOperand({ dateOperator: DateOperator.before }, undefined)).toBe(true);
    expect(hasNoOperand({ dateOperator: DateOperator.after }, '2026-01-01T00:00:00Z')).toBe(false);

    expect(
      hasNoOperand({ dateOperator: DateOperator.between }, ['2026-01-01T00:00:00Z', null]),
    ).toBe(true);
    expect(
      hasNoOperand({ dateOperator: DateOperator.notBetween }, [null, '2026-01-02T00:00:00Z']),
    ).toBe(true);
    expect(
      hasNoOperand({ dateOperator: DateOperator.between }, [
        '2026-01-01T00:00:00Z',
        '2026-01-02T00:00:00Z',
      ]),
    ).toBe(false);

    // dayIn/dayNotIn: null/undefined list is no operand; null element inside array throws in checkDate
    expect(hasNoOperand({ dateOperator: DateOperator.dayIn }, null)).toBe(true);
    expect(hasNoOperand({ dateOperator: DateOperator.dayIn }, ['monday'])).toBe(false);
    expect(hasNoOperand({ dateOperator: DateOperator.dayIn }, ['monday', null])).toBe(false);

    // Null literal offset is no operand; valid or path offset is not
    expect(
      hasNoOperand(
        { dateOperator: DateOperator.after, offset: { value: null } },
        '2026-01-01T00:00:00Z',
      ),
    ).toBe(true);
    expect(
      hasNoOperand(
        { dateOperator: DateOperator.after, offset: { value: { ahead: { days: 1 } } } },
        '2026-01-01T00:00:00Z',
      ),
    ).toBe(false);
    expect(
      hasNoOperand(
        { dateOperator: DateOperator.after, offset: { path: 'shift' } },
        '2026-01-01T00:00:00Z',
      ),
    ).toBe(false);
  });
});
