import { describe, expect, it } from 'vitest';
import { toGherkin } from '@qastudio/codegen';
import type { TestCase } from '@qastudio/protocol';
import { importGherkin } from '../src/spec/gherkin.ts';

const FEATURE = `
@checkout
Feature: Checkout
  Shoppers pay for their basket.

  Background:
    Given I am signed in as "ada@example.com"

  @smoke
  Scenario: Pay by card
    The happy path.
    Given I have 2 items in my basket
    When I pay with card "4111 1111 1111 1111"
    Then I see "Payment accepted"
    And an email receipt is sent
    When I open my orders
      | order | status |
      | 1001  | paid   |

  Scenario Outline: Coupons
    When I apply the coupon "<code>"
    Then the total is <total>

    Examples:
      | code  | total |
      | SAVE5 | 95    |
      | FREE  | 0     |
`;

describe('Gherkin import', () => {
  const { tests, warnings } = importGherkin(FEATURE);

  it('turns scenarios into manual tests with expected results from Then', () => {
    expect(warnings).toEqual([]);
    expect(tests.map((t) => t.title)).toEqual(['Pay by card', 'Coupons']);
    const [pay] = tests;
    expect(pay?.type).toBe('manual');
    expect(pay?.tags).toEqual(['checkout', 'smoke']);
    expect(pay?.description).toBe('The happy path.');
    expect(pay?.steps.map((s) => [s.description, s.expected])).toEqual([
      ['Given I am signed in as "ada@example.com"', undefined],
      ['Given I have 2 items in my basket', undefined],
      ['When I pay with card "4111 1111 1111 1111"', 'I see "Payment accepted"'],
      ['Check', 'an email receipt is sent'],
      ['When I open my orders\n| order | status |\n| 1001 | paid |', undefined],
    ]);
  });

  it('turns outlines into data rows and <params> into {{variables}}', () => {
    const coupons = tests[1];
    expect(coupons?.rows).toEqual([
      { code: 'SAVE5', total: '95' },
      { code: 'FREE', total: '0' },
    ]);
    expect(coupons?.steps.at(-1)).toMatchObject({
      description: 'When I apply the coupon "{{code}}"',
      expected: 'the total is {{total}}',
    });
  });

  it('reads back what QA Studio exports', () => {
    const tc: TestCase = {
      schemaVersion: 1,
      id: 'TC-1',
      title: 'Sign in',
      tags: ['smoke'],
      steps: [
        { id: 'a', action: 'navigate', value: '/login' },
        { id: 'b', action: 'click', target: { by: 'role', role: 'button', name: 'Go' } },
        {
          id: 'c',
          action: 'assert',
          target: { by: 'role', role: 'heading' },
          assert: { type: 'visible' },
        },
      ],
    };
    const back = importGherkin(toGherkin([tc], 'F')).tests[0];
    expect(back?.title).toBe('Sign in');
    expect(back?.tags).toEqual(['smoke', 'TC-1']);
    expect(back?.steps.map((s) => s.description)).toEqual([
      'Given I open "/login"',
      'When I click button "Go"',
    ]);
    expect(back?.steps[1]?.expected).toBe('heading is visible');
  });
});
