import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { TestCase } from '@qastudio/protocol';
import { toCypress, toGherkin, toSeleniumJava, toSeleniumPython } from '../src/index.ts';

const root = join(new URL('.', import.meta.url).pathname, '../../../examples/demo-project/tests');
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.test.yaml') ? [p] : [];
  });
const tests = walk(root).map((f) => parse(readFileSync(f, 'utf8')) as TestCase);
const byId = (id: string) => tests.find((t) => t.id === id) as TestCase;

function hasPython(): boolean {
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('Gherkin export', () => {
  const g = toGherkin(tests, 'Demo project');
  it('writes scenarios with Given/When/Then and outlines for data', () => {
    expect(g.startsWith('Feature: Demo project\n')).toBe(true);
    expect(g).toContain('  @smoke @auth @TC-0001\n  Scenario: Sign in with valid credentials');
    expect(g).toContain('    Given I open "/login.html"');
    expect(g).toContain('    And I enter "••••••" in field "Password"');
    expect(g).toContain('    And I click button "Sign in"');
    expect(g).toContain('  Scenario Outline: Wrong credentials are rejected (data-driven)');
    expect(g).toContain('    When I enter "<email>" in field "Email"');
    expect(g).toContain('      | email | password |');
    expect(g).toContain('in the frame "#payment"');
  });
});

describe('Selenium Python export', () => {
  const py = toSeleniumPython(tests, { baseUrl: 'http://127.0.0.1:4400' });
  it('uses CSS/XPath locators, waits and frames', () => {
    expect(py).toContain('BASE_URL = os.environ.get("BASE_URL", "http://127.0.0.1:4400")');
    expect(py).toContain('def test_sign_in_with_valid_credentials(driver):');
    expect(py).toContain(`clickable(driver, (By.XPATH, "//*[@role='button' or self::button`);
    expect(py).toContain('driver.switch_to.frame(element(driver, (By.CSS_SELECTOR, "#payment")))');
    expect(py).toContain('@pytest.mark.parametrize("row", [');
    expect(py).toContain('VARS["message"] = value_of(');
    expect(py).toContain('pytest.skip("manual test")');
  });
  it.runIf(hasPython())('is valid Python', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qas-py-'));
    writeFileSync(join(dir, 'test_demo.py'), py);
    execFileSync('python3', ['-m', 'py_compile', join(dir, 'test_demo.py')]);
  });
});

describe('Selenium Java export', () => {
  const java = toSeleniumJava([byId('TC-0001'), byId('TC-0010')], { className: 'DemoTest' });
  it('writes a JUnit 5 class, one test per data row', () => {
    expect(java).toContain('class DemoTest {');
    expect(java).toContain('    void signInWithValidCredentials() throws Exception {');
    expect(java).toContain('void wrongCredentialsAreRejectedDataDrivenRow2()');
    expect(java).toContain('Map.entry("email", "nobody@example.com")');
    expect(java).toContain('field2.sendKeys(v("email", row));');
    // Balanced braces: a cheap structural check without a JDK.
    expect(java.split('{').length).toBe(java.split('}').length);
  });
});

describe('Cypress export', () => {
  const cy = toCypress(tests, { baseUrl: 'http://127.0.0.1:4400' }, 'Demo');
  it('uses Testing Library commands and cypress-iframe', () => {
    expect(cy).toContain("cy.findByRole('button', { name: /Sign in/i }).click();");
    expect(cy).toContain("cy.findByLabelText(/Email/i).clear().type('ada@example.com');");
    expect(cy).toContain("cy.iframe('#payment').findByLabelText(/Card number/i)");
    expect(cy).toContain('cypress-iframe');
    expect(cy).toContain('cy.then(() => {');
    expect(cy).toContain("it.skip('TC-0007 ");
  });
  it('is valid JavaScript', () => {
    const sf = ts.createSourceFile('a.cy.js', cy, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const diags = (sf as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
    expect(diags.map((d) => d.messageText)).toEqual([]);
  });
});
