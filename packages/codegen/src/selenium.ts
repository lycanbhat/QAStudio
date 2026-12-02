/**
 * Tests as Selenium WebDriver code: Python (pytest) or Java (JUnit 5). Locators become CSS or
 * XPath (see selectors.ts); checks retry with WebDriverWait like Playwright's assertions.
 */
import type { Assertion, Locator, Step, TestCase } from '@qastudio/protocol';
import {
  KEYS,
  bySelector,
  camel,
  expectedText,
  extraNth,
  frameSelector,
  parts,
  rowsOf,
  snake,
  stepComment,
} from './targets.ts';

export interface SeleniumOptions {
  baseUrl?: string | undefined;
}

// ---------------------------------------------------------------- Python

const pyStr = (s: string) =>
  `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;

/** A Python expression for a value with `{{variables}}`. */
function pyVal(s: string, row: boolean): string {
  const ps = parts(s).map((p) =>
    'text' in p
      ? pyStr(p.text)
      : row
        ? `str(var(${pyStr(p.variable)}, row))`
        : `str(var(${pyStr(p.variable)}))`,
  );
  return ps.filter((p, i) => p !== '""' || ps.length === 1 || i === 0).join(' + ') || '""';
}

function pyBy(l: { by: 'css' | 'xpath'; value: string }): string {
  return `(By.${l.by === 'css' ? 'CSS_SELECTOR' : 'XPATH'}, ${pyStr(l.value)})`;
}

function pyLoc(l: Locator): string {
  const n = extraNth(l);
  return n === undefined ? pyBy(bySelector(l)) : `${pyBy(bySelector(l))}, ${n}`;
}

function pyKeys(key: string): string {
  return key
    .split('+')
    .map((k) => (KEYS[k] ? `Keys.${KEYS[k]}` : pyStr(k.length === 1 ? k.toLowerCase() : k)))
    .join(', ');
}

function pyAssert(a: Assertion, target: Locator | undefined, row: boolean): string[] {
  const t = a.target ?? target;
  const loc = t ? pyLoc(t) : '';
  const v = pyVal(a.value ?? '', row);
  const neg = a.not ? 'not ' : '';
  const check = (cond: string, msg: string) => [
    `eventually(driver, lambda: ${neg}(${cond}), ${pyStr(`${a.not ? 'NOT ' : ''}${msg}`)})`,
  ];
  const el = `element(driver, ${loc})`;
  const text = (s: string) => (a.ignoreCase ? `${s}.lower()` : s);
  switch (a.type) {
    case 'visible':
      return check(`is_visible(driver, ${loc})`, 'visible');
    case 'hidden':
      return check(`not is_visible(driver, ${loc})`, 'hidden');
    case 'enabled':
      return check(`${el}.is_enabled()`, 'enabled');
    case 'disabled':
      return check(`not ${el}.is_enabled()`, 'disabled');
    case 'checked':
      return check(`${el}.is_selected()`, 'checked');
    case 'unchecked':
      return check(`not ${el}.is_selected()`, 'unchecked');
    case 'editable':
      return check(`${el}.is_enabled() and not ${el}.get_attribute("readonly")`, 'editable');
    case 'focused':
      return check(`driver.switch_to.active_element == ${el}`, 'focused');
    case 'textEquals':
      return check(`${text(`${el}.text.strip()`)} == ${text(v)}`, `text equals ${a.value ?? ''}`);
    case 'textContains':
      return check(`${text(v)} in ${text(`${el}.text`)}`, `text contains ${a.value ?? ''}`);
    case 'textMatches':
      return check(
        `re.search(${v}, ${el}.text${a.ignoreCase ? ', re.I' : ''})`,
        `text matches ${a.value ?? ''}`,
      );
    case 'valueEquals':
      return check(`${el}.get_attribute("value") == ${v}`, `value equals ${a.value ?? ''}`);
    case 'attributeEquals':
      return check(
        `${el}.get_attribute(${pyStr(a.attribute ?? '')}) == ${v}`,
        `${a.attribute} equals ${a.value ?? ''}`,
      );
    case 'attributeContains':
      return check(
        `${v} in (${el}.get_attribute(${pyStr(a.attribute ?? '')}) or "")`,
        `${a.attribute} contains ${a.value ?? ''}`,
      );
    case 'count':
      return check(
        `len([e for e in driver.find_elements(*${pyBy(bySelector(t ?? { by: 'css', selector: '*' }))}) if ${t && t.by !== 'css' && t.by !== 'xpath' && t.by !== 'testId' ? 'e.is_displayed()' : 'True'}]) == ${a.count ?? Number(a.value ?? 0)}`,
        `count is ${a.count ?? a.value ?? ''}`,
      );
    case 'urlEquals':
      return check(`driver.current_url == url(${v})`, `URL equals ${a.value ?? ''}`);
    case 'urlContains':
      return check(`${v} in driver.current_url`, `URL contains ${a.value ?? ''}`);
    case 'urlMatches':
      return check(`re.search(${v}, driver.current_url)`, `URL matches ${a.value ?? ''}`);
    case 'titleEquals':
      return check(`driver.title == ${v}`, `title equals ${a.value ?? ''}`);
    case 'titleContains':
      return check(`${v} in driver.title`, `title contains ${a.value ?? ''}`);
    default:
      return [`# Not available in Selenium: ${a.type} check`];
  }
}

function pyStep(s: Step, row: boolean): string[] {
  const v = s.value ?? '';
  const val = pyVal(v, row);
  const loc = s.target ? pyLoc(s.target) : null;
  const el = (clickable = false) =>
    loc
      ? `${clickable ? 'clickable' : 'element'}(driver, ${loc})`
      : 'driver.switch_to.active_element';
  const out: string[] = [];
  switch (s.action) {
    case 'navigate':
      out.push(`driver.get(url(${val}))`);
      break;
    case 'goBack':
      out.push('driver.back()');
      break;
    case 'goForward':
      out.push('driver.forward()');
      break;
    case 'reload':
      out.push('driver.refresh()');
      break;
    case 'click':
      out.push(`${el(true)}.click()`);
      break;
    case 'dblclick':
      out.push(`ActionChains(driver).double_click(${el(true)}).perform()`);
      break;
    case 'rightClick':
      out.push(`ActionChains(driver).context_click(${el(true)}).perform()`);
      break;
    case 'hover':
      out.push(`ActionChains(driver).move_to_element(${el()}).perform()`);
      break;
    case 'fill':
      out.push(`field = ${el()}`, 'field.clear()', `field.send_keys(${val})`);
      break;
    case 'type':
      out.push(`${el()}.send_keys(${val})`);
      break;
    case 'press':
      out.push(`${el()}.send_keys(${pyKeys(v)})`);
      break;
    case 'selectOption':
      out.push(`Select(${el()}).select_by_visible_text(${val})`);
      break;
    case 'check':
    case 'uncheck':
      out.push(
        `box = ${el(true)}`,
        `if ${s.action === 'check' ? 'not ' : ''}box.is_selected():`,
        '    box.click()',
      );
      break;
    case 'scroll':
      out.push(
        loc
          ? `driver.execute_script("arguments[0].scrollIntoView({block: 'center'})", ${el()})`
          : `driver.execute_script("window.scrollBy(" + ${pyStr(v || '0,600')} + ")")`,
      );
      break;
    case 'wait':
      out.push(`time.sleep(${Number(v) / 1000 || 0})`);
      break;
    case 'waitFor': {
      const state = s.options?.state ?? 'visible';
      out.push(
        state === 'hidden' || state === 'detached'
          ? `eventually(driver, lambda: not is_visible(driver, ${loc}), "hidden")`
          : `element(driver, ${loc})`,
      );
      break;
    }
    case 'waitForUrl':
      out.push(`eventually(driver, lambda: ${val} in driver.current_url, "URL")`);
      break;
    case 'waitForLoadState':
      out.push(
        `eventually(driver, lambda: driver.execute_script("return document.readyState") == "complete", "page load")`,
      );
      break;
    case 'assert':
      if (s.assert) out.push(...pyAssert(s.assert, s.target, row));
      break;
    case 'evaluate': {
      const call = `driver.execute_script(${pyStr(`return (${v})`)})`;
      const name = s.options?.variable;
      out.push(name ? `VARS[${pyStr(name)}] = str(${call})` : call);
      break;
    }
    case 'setVariable': {
      const name = s.options?.variable ?? 'value';
      out.push(`VARS[${pyStr(name)}] = ${loc ? `value_of(${el()})` : val}`);
      break;
    }
    default:
      out.push(`# ${stepComment(s)}`);
      if (s.action !== 'manual') out.push('# (no Selenium equivalent; do this by hand)');
  }
  if (s.frame?.length) {
    return [
      ...s.frame.map((f) => `driver.switch_to.frame(element(driver, ${pyBy(frameSelector(f))}))`),
      ...out,
      'driver.switch_to.default_content()',
    ];
  }
  return out;
}

const PY_HELPERS = `
def url(path):
    return path if re.match(r"^[a-z][a-z0-9+.-]*:", path, re.I) else BASE_URL.rstrip("/") + "/" + path.lstrip("/")


def var(name, row=None):
    """A {{variable}}: data row first, then VARS, then the environment (secrets)."""
    if row and name in row:
        return row[name]
    return VARS.get(name, os.environ.get(name, ""))


def matches(driver, locator):
    """Elements a locator finds, visible ones only when there are any (like Playwright)."""
    found = driver.find_elements(*locator)
    shown = [e for e in found if e.is_displayed()]
    return shown or found


def element(driver, locator, nth=None):
    WebDriverWait(driver, TIMEOUT).until(EC.presence_of_element_located(locator))
    return matches(driver, locator)[nth or 0]


def clickable(driver, locator, nth=None):
    def ready(_):
        found = matches(driver, locator)
        el = found[nth or 0] if len(found) > (nth or 0) else None
        return el if el is not None and el.is_displayed() and el.is_enabled() else False
    return WebDriverWait(driver, TIMEOUT).until(ready)


def value_of(el):
    """A field's value, or an element's text."""
    if el.tag_name.lower() in ("input", "textarea", "select"):
        return el.get_attribute("value") or ""
    return el.text.strip()


def is_visible(driver, locator, nth=None):
    found = matches(driver, locator)
    return len(found) > (nth or 0) and found[nth or 0].is_displayed()


def eventually(driver, check, what):
    """Retry a check until it passes, like Playwright's assertions."""
    def ok(_):
        try:
            return bool(check())
        except (NoSuchElementException, StaleElementReferenceException, IndexError):
            return False
    WebDriverWait(driver, TIMEOUT).until(ok, f"Expected: {what}")


@pytest.fixture
def driver():
    d = webdriver.Chrome()
    d.set_window_size(1280, 800)
    yield d
    d.quit()
`;

export function toSeleniumPython(tests: TestCase[], options: SeleniumOptions = {}): string {
  const vars: Record<string, string> = {};
  for (const tc of tests) Object.assign(vars, tc.variables ?? {});
  const lines = [
    '"""Generated by QA Studio. Run with: pip install selenium pytest && pytest"""',
    'import os',
    'import re',
    'import time',
    '',
    'import pytest',
    'from selenium import webdriver',
    'from selenium.common.exceptions import NoSuchElementException, StaleElementReferenceException',
    'from selenium.webdriver.common.action_chains import ActionChains',
    'from selenium.webdriver.common.by import By',
    'from selenium.webdriver.common.keys import Keys',
    'from selenium.webdriver.support import expected_conditions as EC',
    'from selenium.webdriver.support.ui import Select, WebDriverWait',
    '',
    `BASE_URL = os.environ.get("BASE_URL", ${pyStr(options.baseUrl ?? 'http://localhost:3000')})`,
    'TIMEOUT = 10',
    `VARS = {${Object.entries(vars)
      .map(([k, v]) => `${pyStr(k)}: ${pyStr(v)}`)
      .join(', ')}}`,
    PY_HELPERS,
  ];
  const names = new Set<string>();
  for (const tc of tests) {
    let name = `test_${snake(tc.title)}`;
    for (let i = 2; names.has(name); i++) name = `test_${snake(tc.title)}_${i}`;
    names.add(name);
    const rows = rowsOf(tc);
    lines.push('');
    if (rows.length) {
      lines.push(
        `@pytest.mark.parametrize("row", [${rows
          .map(
            (r) =>
              `{${Object.entries(r)
                .map(([k, v]) => `${pyStr(k)}: ${pyStr(v)}`)
                .join(', ')}}`,
          )
          .join(', ')}])`,
      );
    }
    lines.push(`def ${name}(driver${rows.length ? ', row' : ''}):`);
    lines.push(`    """${tc.id}: ${tc.title.replace(/"""/g, "'''")}"""`);
    if (tc.data?.file && !rows.length) lines.push(`    # Data rows come from ${tc.data.file}`);
    const runnable = tc.steps.filter((s) => s.enabled !== false);
    if (runnable.every((s) => s.action === 'manual')) {
      lines.push('    pytest.skip("manual test")');
    }
    for (const s of runnable) {
      const exp = expectedText(s);
      lines.push(`    # ${stepComment(s).replace(/\n/g, ' ')}`);
      for (const l of pyStep(s, rows.length > 0)) lines.push(`    ${l}`);
      if (exp && s.action !== 'assert') lines.push(`    # Expected: ${exp.replace(/\n/g, ' ')}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- Java

const javaStr = (s: string) =>
  `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;

function javaVal(s: string, row: boolean): string {
  const ps = parts(s).map((p) =>
    'text' in p
      ? javaStr(p.text)
      : row
        ? `v(${javaStr(p.variable)}, row)`
        : `v(${javaStr(p.variable)})`,
  );
  return ps.filter((p, i) => p !== '""' || ps.length === 1 || i === 0).join(' + ') || '""';
}

function javaBy(l: { by: 'css' | 'xpath'; value: string }): string {
  return `By.${l.by === 'css' ? 'cssSelector' : 'xpath'}(${javaStr(l.value)})`;
}

function javaLoc(l: Locator): string {
  const n = extraNth(l);
  return n === undefined ? javaBy(bySelector(l)) : `${javaBy(bySelector(l))}, ${n}`;
}

function javaKeys(key: string): string {
  const ks = key
    .split('+')
    .map((k) => (KEYS[k] ? `Keys.${KEYS[k]}` : javaStr(k.length === 1 ? k.toLowerCase() : k)));
  return ks.length > 1 ? `Keys.chord(${ks.join(', ')})` : (ks[0] ?? '""');
}

function javaAssert(a: Assertion, target: Locator | undefined, row: boolean): string[] {
  const t = a.target ?? target;
  const loc = t ? javaLoc(t) : '';
  const v = javaVal(a.value ?? '', row);
  const el = `element(${loc})`;
  const check = (cond: string, msg: string) => [
    `eventually(() -> ${a.not ? '!' : ''}(${cond}), ${javaStr(`${a.not ? 'NOT ' : ''}${msg}`)});`,
  ];
  const text = (s: string) => (a.ignoreCase ? `${s}.toLowerCase()` : s);
  switch (a.type) {
    case 'visible':
      return check(`isVisible(${loc})`, 'visible');
    case 'hidden':
      return check(`!isVisible(${loc})`, 'hidden');
    case 'enabled':
      return check(`${el}.isEnabled()`, 'enabled');
    case 'disabled':
      return check(`!${el}.isEnabled()`, 'disabled');
    case 'checked':
      return check(`${el}.isSelected()`, 'checked');
    case 'unchecked':
      return check(`!${el}.isSelected()`, 'unchecked');
    case 'editable':
      return check(`${el}.isEnabled() && ${el}.getAttribute("readonly") == null`, 'editable');
    case 'focused':
      return check(`driver.switchTo().activeElement().equals(${el})`, 'focused');
    case 'textEquals':
      return check(
        `${text(`${el}.getText().trim()`)}.equals(${text(`(${v})`)})`,
        `text equals ${a.value ?? ''}`,
      );
    case 'textContains':
      return check(
        `${text(`${el}.getText()`)}.contains(${text(`(${v})`)})`,
        `text contains ${a.value ?? ''}`,
      );
    case 'textMatches':
      return check(
        `java.util.regex.Pattern.compile(${v}${a.ignoreCase ? ', java.util.regex.Pattern.CASE_INSENSITIVE' : ''}).matcher(${el}.getText()).find()`,
        `text matches ${a.value ?? ''}`,
      );
    case 'valueEquals':
      return check(`(${v}).equals(${el}.getAttribute("value"))`, `value equals ${a.value ?? ''}`);
    case 'attributeEquals':
      return check(
        `(${v}).equals(${el}.getAttribute(${javaStr(a.attribute ?? '')}))`,
        `${a.attribute} equals ${a.value ?? ''}`,
      );
    case 'attributeContains':
      return check(
        `String.valueOf(${el}.getAttribute(${javaStr(a.attribute ?? '')})).contains(${v})`,
        `${a.attribute} contains ${a.value ?? ''}`,
      );
    case 'count':
      return check(
        `driver.findElements(${javaBy(bySelector(t ?? { by: 'css', selector: '*' }))}).stream().filter(e -> ${t && t.by !== 'css' && t.by !== 'xpath' && t.by !== 'testId' ? 'e.isDisplayed()' : 'true'}).count() == ${a.count ?? Number(a.value ?? 0)}`,
        `count is ${a.count ?? a.value ?? ''}`,
      );
    case 'urlEquals':
      return check(`driver.getCurrentUrl().equals(url(${v}))`, `URL equals ${a.value ?? ''}`);
    case 'urlContains':
      return check(`driver.getCurrentUrl().contains(${v})`, `URL contains ${a.value ?? ''}`);
    case 'urlMatches':
      return check(
        `java.util.regex.Pattern.compile(${v}).matcher(driver.getCurrentUrl()).find()`,
        `URL matches ${a.value ?? ''}`,
      );
    case 'titleEquals':
      return check(`driver.getTitle().equals(${v})`, `title equals ${a.value ?? ''}`);
    case 'titleContains':
      return check(`driver.getTitle().contains(${v})`, `title contains ${a.value ?? ''}`);
    default:
      return [`// Not available in Selenium: ${a.type} check`];
  }
}

function javaStep(s: Step, row: boolean, n: number): string[] {
  const v = s.value ?? '';
  const val = javaVal(v, row);
  const loc = s.target ? javaLoc(s.target) : null;
  const el = (clickable = false) =>
    loc ? `${clickable ? 'clickable' : 'element'}(${loc})` : 'driver.switchTo().activeElement()';
  const out: string[] = [];
  switch (s.action) {
    case 'navigate':
      out.push(`driver.get(url(${val}));`);
      break;
    case 'goBack':
      out.push('driver.navigate().back();');
      break;
    case 'goForward':
      out.push('driver.navigate().forward();');
      break;
    case 'reload':
      out.push('driver.navigate().refresh();');
      break;
    case 'click':
      out.push(`${el(true)}.click();`);
      break;
    case 'dblclick':
      out.push(`new Actions(driver).doubleClick(${el(true)}).perform();`);
      break;
    case 'rightClick':
      out.push(`new Actions(driver).contextClick(${el(true)}).perform();`);
      break;
    case 'hover':
      out.push(`new Actions(driver).moveToElement(${el()}).perform();`);
      break;
    case 'fill':
      out.push(
        `WebElement field${n} = ${el()};`,
        `field${n}.clear();`,
        `field${n}.sendKeys(${val});`,
      );
      break;
    case 'type':
      out.push(`${el()}.sendKeys(${val});`);
      break;
    case 'press':
      out.push(`${el()}.sendKeys(${javaKeys(v)});`);
      break;
    case 'selectOption':
      out.push(`new Select(${el()}).selectByVisibleText(${val});`);
      break;
    case 'check':
    case 'uncheck':
      out.push(
        `WebElement box${n} = ${el(true)};`,
        `if (${s.action === 'check' ? '!' : ''}box${n}.isSelected()) box${n}.click();`,
      );
      break;
    case 'scroll':
      out.push(
        loc
          ? `((JavascriptExecutor) driver).executeScript("arguments[0].scrollIntoView({block: 'center'})", ${el()});`
          : `((JavascriptExecutor) driver).executeScript("window.scrollBy(" + ${javaStr(v || '0,600')} + ")");`,
      );
      break;
    case 'wait':
      out.push(`Thread.sleep(${Number(v) || 0});`);
      break;
    case 'waitFor': {
      const state = s.options?.state ?? 'visible';
      out.push(
        state === 'hidden' || state === 'detached'
          ? `eventually(() -> !isVisible(${loc}), "hidden");`
          : `element(${loc});`,
      );
      break;
    }
    case 'waitForUrl':
      out.push(`eventually(() -> driver.getCurrentUrl().contains(${val}), "URL");`);
      break;
    case 'waitForLoadState':
      out.push(
        `eventually(() -> "complete".equals(((JavascriptExecutor) driver).executeScript("return document.readyState")), "page load");`,
      );
      break;
    case 'assert':
      if (s.assert) out.push(...javaAssert(s.assert, s.target, row));
      break;
    case 'evaluate': {
      const call = `((JavascriptExecutor) driver).executeScript(${javaStr(`return (${v})`)})`;
      const name = s.options?.variable;
      out.push(name ? `VARS.put(${javaStr(name)}, String.valueOf(${call}));` : `${call};`);
      break;
    }
    case 'setVariable': {
      const name = s.options?.variable ?? 'value';
      out.push(`VARS.put(${javaStr(name)}, ${loc ? `valueOf(${el()})` : val});`);
      break;
    }
    default:
      out.push(`// ${stepComment(s)}`);
      if (s.action !== 'manual') out.push('// (no Selenium equivalent; do this by hand)');
  }
  if (s.frame?.length) {
    return [
      ...s.frame.map((f) => `driver.switchTo().frame(element(${javaBy(frameSelector(f))}));`),
      ...out,
      'driver.switchTo().defaultContent();',
    ];
  }
  return out;
}

export function toSeleniumJava(
  tests: TestCase[],
  options: SeleniumOptions & { className?: string } = {},
): string {
  const vars: Record<string, string> = {};
  for (const tc of tests) Object.assign(vars, tc.variables ?? {});
  const cls = options.className ?? 'QaStudioTest';
  const L: string[] = [
    '// Generated by QA Studio. Needs selenium-java 4 and JUnit 5.',
    'import java.time.Duration;',
    'import java.util.List;',
    'import java.util.Map;',
    'import java.util.function.BooleanSupplier;',
    '',
    'import org.junit.jupiter.api.AfterEach;',
    'import org.junit.jupiter.api.Assumptions;',
    'import org.junit.jupiter.api.BeforeEach;',
    'import org.junit.jupiter.api.DisplayName;',
    'import org.junit.jupiter.api.Test;',
    'import org.openqa.selenium.*;',
    'import org.openqa.selenium.chrome.ChromeDriver;',
    'import org.openqa.selenium.interactions.Actions;',
    'import org.openqa.selenium.support.ui.ExpectedConditions;',
    'import org.openqa.selenium.support.ui.Select;',
    'import org.openqa.selenium.support.ui.WebDriverWait;',
    '',
    `class ${cls} {`,
    `    static final String BASE_URL = System.getenv().getOrDefault("BASE_URL", ${javaStr(options.baseUrl ?? 'http://localhost:3000')});`,
    '    static final Duration TIMEOUT = Duration.ofSeconds(10);',
    `    final Map<String, String> VARS = new java.util.HashMap<>(Map.ofEntries(${Object.entries(
      vars,
    )
      .map(([k, v]) => `Map.entry(${javaStr(k)}, ${javaStr(v)})`)
      .join(', ')}));`,
    '    WebDriver driver;',
    '',
    '    @BeforeEach',
    '    void open() {',
    '        driver = new ChromeDriver();',
    '        driver.manage().window().setSize(new Dimension(1280, 800));',
    '    }',
    '',
    '    @AfterEach',
    '    void close() {',
    '        if (driver != null) driver.quit();',
    '    }',
    '',
    '    String url(String path) {',
    '        return path.matches("(?i)^[a-z][a-z0-9+.-]*:.*") ? path : BASE_URL.replaceAll("/+$", "") + "/" + path.replaceAll("^/+", "");',
    '    }',
    '',
    '    /** A {{variable}}: data row first, then VARS, then the environment (secrets). */',
    '    String v(String name, Map<String, String> row) {',
    '        if (row != null && row.containsKey(name)) return row.get(name);',
    '        return VARS.getOrDefault(name, System.getenv().getOrDefault(name, ""));',
    '    }',
    '',
    '    String v(String name) {',
    '        return v(name, null);',
    '    }',
    '',
    '    WebElement element(By by) {',
    '        return element(by, 0);',
    '    }',
    '',
    '    /** Elements a locator finds, visible ones only when there are any (like Playwright). */',
    '    List<WebElement> matches(By by) {',
    '        List<WebElement> found = driver.findElements(by);',
    '        List<WebElement> shown = found.stream().filter(WebElement::isDisplayed).toList();',
    '        return shown.isEmpty() ? found : shown;',
    '    }',
    '',
    '    WebElement element(By by, int nth) {',
    '        new WebDriverWait(driver, TIMEOUT).until(ExpectedConditions.presenceOfElementLocated(by));',
    '        return matches(by).get(nth);',
    '    }',
    '',
    '    WebElement clickable(By by) {',
    '        return clickable(by, 0);',
    '    }',
    '',
    '    WebElement clickable(By by, int nth) {',
    '        return new WebDriverWait(driver, TIMEOUT).ignoring(StaleElementReferenceException.class).until(d -> {',
    '            List<WebElement> found = matches(by);',
    '            WebElement el = found.size() > nth ? found.get(nth) : null;',
    '            return el != null && el.isDisplayed() && el.isEnabled() ? el : null;',
    '        });',
    '    }',
    '',
    "    /** A field's value, or an element's text. */",
    '    String valueOf(WebElement el) {',
    '        String tag = el.getTagName().toLowerCase();',
    '        if (tag.equals("input") || tag.equals("textarea") || tag.equals("select")) {',
    '            String v = el.getAttribute("value");',
    '            return v == null ? "" : v;',
    '        }',
    '        return el.getText().trim();',
    '    }',
    '',
    '    boolean isVisible(By by) {',
    '        return isVisible(by, 0);',
    '    }',
    '',
    '    boolean isVisible(By by, int nth) {',
    '        List<WebElement> found = matches(by);',
    '        return found.size() > nth && found.get(nth).isDisplayed();',
    '    }',
    '',
    "    /** Retry a check until it passes, like Playwright's assertions. */",
    '    void eventually(BooleanSupplier check, String what) {',
    '        new WebDriverWait(driver, TIMEOUT)',
    '            .ignoring(NoSuchElementException.class)',
    '            .ignoring(StaleElementReferenceException.class)',
    '            .ignoring(IndexOutOfBoundsException.class)',
    '            .withMessage("Expected: " + what)',
    '            .until(d -> check.getAsBoolean());',
    '    }',
  ];
  const names = new Set<string>();
  for (const tc of tests) {
    const rows = rowsOf(tc);
    const variants = rows.length
      ? rows.map((r, i) => ({ row: r, suffix: `Row${i + 1}` }))
      : [{ row: null, suffix: '' }];
    for (const { row, suffix } of variants) {
      let name = camel(tc.title) + suffix;
      for (let i = 2; names.has(name); i++) name = `${camel(tc.title)}${suffix}${i}`;
      names.add(name);
      L.push(
        '',
        '    @Test',
        `    @DisplayName(${javaStr(`${tc.id} ${tc.title}${suffix ? ` [${suffix}]` : ''}`)})`,
      );
      L.push(`    void ${name}() throws Exception {`);
      if (row) {
        L.push(
          `        Map<String, String> row = Map.ofEntries(${Object.entries(row)
            .map(([k, v]) => `Map.entry(${javaStr(k)}, ${javaStr(v)})`)
            .join(', ')});`,
        );
      }
      if (tc.data?.file && !rows.length) L.push(`        // Data rows come from ${tc.data.file}`);
      const runnable = tc.steps.filter((s) => s.enabled !== false);
      if (runnable.every((s) => s.action === 'manual')) {
        L.push('        Assumptions.abort("manual test");');
      }
      runnable.forEach((s, i) => {
        L.push(`        // ${stepComment(s).replace(/\n/g, ' ')}`);
        for (const l of javaStep(s, row !== null, i + 1)) L.push(`        ${l}`);
        const exp = expectedText(s);
        if (exp && s.action !== 'assert') L.push(`        // Expected: ${exp.replace(/\n/g, ' ')}`);
      });
      L.push('    }');
    }
  }
  L.push('}');
  return `${L.join('\n')}\n`;
}
