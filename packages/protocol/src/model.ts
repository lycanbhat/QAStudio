/**
 * Test model: the on-disk format of test cases (`*.test.yaml`) and the project
 * manifest (`qastudio.yaml`), plus the step result returned by the executor.
 *
 * Files are YAML; these schemas validate the parsed document. Bump
 * TEST_SCHEMA_VERSION for breaking changes and add a migration in the Rust loader.
 */
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { Obj, StringEnum } from './schemaUtil.ts';

export const TEST_SCHEMA_VERSION = 1;
export const PROJECT_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------- locators

const nth = Type.Optional(
  Type.Integer({ minimum: 0, description: 'Pick the n-th match (0-based)' }),
);
const exact = Type.Optional(Type.Boolean({ description: 'Exact, case-sensitive match' }));
const by = <T extends string>(v: T) => Type.Literal(v);

/**
 * How to find an element. Mirrors Playwright's recommended locators so tests export
 * to clean `getByRole(...)`-style code. Tagged by `by`.
 */
export const Locator = Type.Union(
  [
    Obj({ by: by('role'), role: Type.String(), name: Type.Optional(Type.String()), exact, nth }),
    Obj({ by: by('text'), text: Type.String(), exact, nth }),
    Obj({ by: by('label'), text: Type.String(), exact, nth }),
    Obj({ by: by('placeholder'), text: Type.String(), exact, nth }),
    Obj({ by: by('altText'), text: Type.String(), exact, nth }),
    Obj({ by: by('title'), text: Type.String(), exact, nth }),
    Obj({ by: by('testId'), testId: Type.String(), nth }),
    Obj({ by: by('css'), selector: Type.String(), nth }),
    Obj({ by: by('xpath'), selector: Type.String(), nth }),
  ],
  { $id: 'Locator' },
);

// ---------------------------------------------------------------- steps

export const StepAction = StringEnum(
  [
    'navigate',
    'goBack',
    'goForward',
    'reload',
    'click',
    'dblclick',
    'rightClick',
    'hover',
    'fill',
    'type',
    'press',
    'selectOption',
    'check',
    'uncheck',
    'scroll',
    'wait',
    'waitFor',
    'waitForUrl',
    'waitForLoadState',
    'evaluate',
    'assert',
    'manual',
    'playwright',
    'setVariable',
    'runTest',
    'callApi',
    'a11yScan',
    'perfCheck',
  ],
  {
    $id: 'StepAction',
    description: '`playwright` runs raw Playwright code (fallback for imported code)',
  },
);

export const AssertionType = StringEnum(
  [
    'visible',
    'hidden',
    'enabled',
    'disabled',
    'checked',
    'unchecked',
    'editable',
    'focused',
    'textEquals',
    'textContains',
    'textMatches',
    'valueEquals',
    'attributeEquals',
    'attributeContains',
    'count',
    'urlEquals',
    'urlContains',
    'urlMatches',
    'titleEquals',
    'titleContains',
    'screenshotMatch',
    'apiStatus',
    'apiBodyContains',
    'apiJsonPath',
  ],
  { $id: 'AssertionType' },
);

export const Region = Obj(
  {
    x: Type.Number({ minimum: 0 }),
    y: Type.Number({ minimum: 0 }),
    width: Type.Number({ minimum: 1 }),
    height: Type.Number({ minimum: 1 }),
  },
  { $id: 'Region', description: 'Rectangle in image pixels to ignore during visual diff' },
);

export const Assertion = Obj(
  {
    type: AssertionType,
    target: Type.Optional(Locator),
    value: Type.Optional(
      Type.String({ description: 'Expected text / value / URL / regex source' }),
    ),
    attribute: Type.Optional(Type.String()),
    count: Type.Optional(Type.Integer({ minimum: 0 })),
    not: Type.Optional(Type.Boolean({ description: 'Negate the assertion' })),
    ignoreCase: Type.Optional(Type.Boolean()),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 0 })),
    baseline: Type.Optional(Type.String({ description: 'Visual baseline file name' })),
    threshold: Type.Optional(
      Type.Number({ minimum: 0, maximum: 100, description: 'Allowed visual diff %' }),
    ),
    ignoreRegions: Type.Optional(Type.Array(Region)),
    fullPage: Type.Optional(Type.Boolean()),
  },
  {
    $id: 'Assertion',
    description: 'Retried until it passes or times out. `target` defaults to the step target.',
  },
);

export const KeyModifier = StringEnum(['Alt', 'Control', 'Meta', 'Shift', 'ControlOrMeta'], {
  $id: 'KeyModifier',
});
export const ElementState = StringEnum(['attached', 'detached', 'visible', 'hidden'], {
  $id: 'ElementState',
});
export const PageLoadState = StringEnum(['load', 'domcontentloaded', 'networkidle'], {
  $id: 'PageLoadState',
});
export const HttpMethod = StringEnum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], {
  $id: 'HttpMethod',
});
export const ApiAuth = Obj(
  {
    type: StringEnum(['none', 'bearer', 'basic', 'apiKey']),
    token: Type.Optional(Type.String()),
    username: Type.Optional(Type.String()),
    password: Type.Optional(Type.String()),
    headerName: Type.Optional(Type.String()),
  },
  { $id: 'ApiAuth' },
);
export const ApiRequest = Obj(
  {
    method: HttpMethod,
    headers: Type.Optional(Type.Record(Type.String(), Type.String())),
    body: Type.Optional(Type.String()),
    auth: Type.Optional(ApiAuth),
    extract: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: 'Map of variableName -> JSON path to extract from response JSON',
      }),
    ),
  },
  { $id: 'ApiRequest' },
);
export const A11yImpact = StringEnum(['minor', 'moderate', 'serious', 'critical'], {
  $id: 'A11yImpact',
});
export const PerfBudget = Obj(
  {
    lcpMs: Type.Optional(Type.Number({ minimum: 0 })),
    cls: Type.Optional(Type.Number({ minimum: 0 })),
    ttfbMs: Type.Optional(Type.Number({ minimum: 0 })),
    loadMs: Type.Optional(Type.Number({ minimum: 0 })),
  },
  { $id: 'PerfBudget' },
);

export const StepOptions = Obj(
  {
    button: Type.Optional(StringEnum(['left', 'middle', 'right'])),
    clickCount: Type.Optional(Type.Integer({ minimum: 1 })),
    modifiers: Type.Optional(Type.Array(KeyModifier)),
    force: Type.Optional(Type.Boolean({ description: 'Skip actionability checks' })),
    delayMs: Type.Optional(
      Type.Integer({ minimum: 0, description: 'Delay between keystrokes (type)' }),
    ),
    state: Type.Optional(ElementState),
    loadState: Type.Optional(PageLoadState),
    variable: Type.Optional(
      Type.String({
        description: 'setVariable / evaluate / callApi: store the result in this variable',
      }),
    ),
    api: Type.Optional(ApiRequest),
    a11yImpact: Type.Optional(A11yImpact),
    perfBudget: Type.Optional(PerfBudget),
  },
  { $id: 'StepOptions', description: 'Action-specific options.' },
);

export const Step = Obj(
  {
    id: Type.String({ description: 'Stable id, unique within the test' }),
    action: StepAction,
    description: Type.Optional(
      Type.String({ description: 'Human-readable label for logs and reports' }),
    ),
    target: Type.Optional(Locator),
    frame: Type.Optional(
      Type.Array(Type.String(), {
        description:
          'Selectors of the iframes holding the target, from the top page down (e.g. ["#checkout", "iframe[name=card]"])',
      }),
    ),
    fallbacks: Type.Optional(
      Type.Array(Locator, { description: 'Tried in order if target matches nothing' }),
    ),
    value: Type.Optional(
      Type.String({
        description: 'URL, text, key, option, milliseconds or JS, depending on action',
      }),
    ),
    expected: Type.Optional(
      Type.String({ description: 'Expected result in words (manual / reports)' }),
    ),
    assert: Type.Optional(Assertion),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 0 })),
    screenshot: Type.Optional(
      Type.Boolean({ description: 'Capture a screenshot after this step' }),
    ),
    enabled: Type.Optional(Type.Boolean({ description: 'Default true' })),
    options: Type.Optional(StepOptions),
  },
  { $id: 'Step' },
);

// ---------------------------------------------------------------- test case

/** Data-driven tests: one iteration per row; columns become variables. */
export const DataSource = Obj(
  {
    file: Type.Optional(
      Type.String({ description: 'CSV, XLSX or JSON file, relative to the project root' }),
    ),
    rows: Type.Optional(
      Type.Array(Type.Record(Type.String(), Type.String()), { description: 'Inline rows' }),
    ),
  },
  { $id: 'DataSource' },
);

export const CustomValue = Type.Union([Type.String(), Type.Number(), Type.Boolean()], {
  $id: 'CustomValue',
});

export const MockRule = Obj(
  {
    id: Type.Optional(Type.String()),
    enabled: Type.Optional(Type.Boolean({ description: 'Default true' })),
    url: Type.String({ description: 'Glob (e.g. **/api/*), /regex/flags, or substring' }),
    method: Type.Optional(Type.String({ description: 'Optional HTTP method filter' })),
    status: Type.Optional(Type.Integer({ minimum: 0, maximum: 999 })),
    headers: Type.Optional(Type.Record(Type.String(), Type.String())),
    contentType: Type.Optional(Type.String()),
    body: Type.Optional(Type.String()),
    delayMs: Type.Optional(Type.Integer({ minimum: 0 })),
    abort: Type.Optional(Type.Boolean({ description: 'Abort the request instead of fulfilling' })),
  },
  { $id: 'MockRule', description: 'Network route stub / mock rule.' },
);

export const Priority = StringEnum(['low', 'medium', 'high', 'critical'], { $id: 'Priority' });
export const TestKind = StringEnum(['manual', 'automated', 'hybrid'], { $id: 'TestKind' });

export const TestCase = Obj(
  {
    schemaVersion: Type.Integer({ minimum: 1 }),
    id: Type.String({ description: 'Stable, project-unique id, e.g. TC-0001' }),
    title: Type.String(),
    description: Type.Optional(Type.String()),
    preconditions: Type.Optional(Type.String()),
    priority: Type.Optional(Priority),
    tags: Type.Optional(Type.Array(Type.String())),
    type: Type.Optional(TestKind),
    requirements: Type.Optional(
      Type.Array(Type.String(), { description: 'Linked requirement / story ids' }),
    ),
    owner: Type.Optional(Type.String()),
    testrailCase: Type.Optional(
      Type.Integer({ minimum: 1, description: 'Linked TestRail case id (C123 -> 123)' }),
    ),
    createdBy: Type.Optional(Type.String()),
    createdAt: Type.Optional(Type.String()),
    updatedBy: Type.Optional(Type.String()),
    updatedAt: Type.Optional(Type.String()),
    archived: Type.Optional(
      Type.Boolean({ description: 'Hidden from the tree by default and never run' }),
    ),
    variables: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: 'Test-scope variables ({{name}} in any field)',
      }),
    ),
    data: Type.Optional(DataSource),
    useAuth: Type.Optional(
      Type.String({
        description: 'Auth profile name (.qastudio/auth/<name>.json) to load before running',
      }),
    ),
    saveAuth: Type.Optional(
      Type.String({
        description: 'Save signed-in storageState under this name when the test passes',
      }),
    ),
    mocks: Type.Optional(
      Type.Array(MockRule, { description: 'Network route mocks applied for this test' }),
    ),
    custom: Type.Optional(
      Type.Record(Type.String(), CustomValue, {
        description: 'Values for custom fields declared in qastudio.yaml',
      }),
    ),
    steps: Type.Array(Step),
  },
  { $id: 'TestCase' },
);

// ---------------------------------------------------------------- project manifest

export const ScreenshotMode = StringEnum(['never', 'onFailure', 'always'], {
  $id: 'ScreenshotMode',
});

export const CustomFieldType = StringEnum(['text', 'number', 'boolean', 'select'], {
  $id: 'CustomFieldType',
});

export const CustomFieldDef = Obj(
  {
    key: Type.String({ description: 'Key used in test files (custom.<key>)' }),
    label: Type.String(),
    type: CustomFieldType,
    options: Type.Optional(Type.Array(Type.String(), { description: 'Choices for select fields' })),
  },
  { $id: 'CustomFieldDef' },
);

export const Environment = Obj(
  {
    name: Type.String(),
    baseUrl: Type.Optional(Type.String()),
    variables: Type.Optional(Type.Record(Type.String(), Type.String())),
    secrets: Type.Optional(
      Type.Array(Type.String(), {
        description: 'Secret variable names; values live in the OS keychain',
      }),
    ),
  },
  { $id: 'Environment' },
);

export const RequirementDef = Obj(
  { id: Type.String(), title: Type.Optional(Type.String()) },
  {
    $id: 'RequirementDef',
    description: 'Known requirement/story, so uncovered ones show up in coverage',
  },
);

export const NotifyConfig = Obj(
  {
    desktop: Type.Optional(Type.Boolean()),
    slackWebhook: Type.Optional(Type.String()),
    teamsWebhook: Type.Optional(Type.String()),
    onFailureOnly: Type.Optional(Type.Boolean()),
  },
  { $id: 'NotifyConfig' },
);

export const TrackerKind = StringEnum(['jira', 'github', 'azureDevOps', 'linear'], {
  $id: 'TrackerKind',
});

export const IssueTrackerConfig = Obj(
  {
    kind: TrackerKind,
    url: Type.String({
      description: 'Base URL (e.g. https://org.atlassian.net or https://api.github.com)',
    }),
    projectKey: Type.String({
      description: 'Jira project key, owner/repo for GitHub, team/project id',
    }),
    username: Type.Optional(
      Type.String({ description: 'Account email / username (Jira Basic auth)' }),
    ),
    issueType: Type.Optional(Type.String({ description: 'Issue type (e.g. Bug)' })),
    secretName: Type.Optional(
      Type.String({ description: 'Keychain secret name holding API token' }),
    ),
  },
  { $id: 'IssueTrackerConfig' },
);

export const TestPlan = Obj(
  {
    id: Type.String(),
    name: Type.String(),
    testIds: Type.Optional(Type.Array(Type.String())),
    folders: Type.Optional(Type.Array(Type.String())),
    tags: Type.Optional(Type.Array(Type.String())),
    env: Type.Optional(Type.String()),
    browser: Type.Optional(StringEnum(['chromium', 'chrome', 'msedge', 'firefox', 'webkit'])),
    workers: Type.Optional(Type.Integer({ minimum: 1, maximum: 8 })),
    retries: Type.Optional(Type.Integer({ minimum: 0, maximum: 5 })),
    scheduleCron: Type.Optional(
      Type.String({ description: '5-field cron expression (min hour dom month dow)' }),
    ),
    scheduleEnabled: Type.Optional(Type.Boolean()),
    notify: Type.Optional(NotifyConfig),
  },
  { $id: 'TestPlan' },
);

/** `_folder.yaml` in a tests/ folder: ordering and an optional description. */
export const FolderMeta = Obj(
  {
    description: Type.Optional(Type.String()),
    order: Type.Optional(
      Type.Array(Type.String(), {
        description: 'File and sub-folder names in display order; others follow by name',
      }),
    ),
  },
  { $id: 'FolderMeta' },
);

/** How to start the app under test (like Playwright's `webServer`). */
export const WebServer = Obj(
  {
    command: Type.String({ description: 'Shell command, run in the project folder (or cwd)' }),
    cwd: Type.Optional(
      Type.String({ description: 'Working directory, relative to the project folder' }),
    ),
    url: Type.Optional(
      Type.String({ description: 'URL that answers once the app is up (default: baseUrl)' }),
    ),
    timeoutMs: Type.Optional(
      Type.Integer({ minimum: 1000, description: 'How long to wait for the URL (default 120000)' }),
    ),
    env: Type.Optional(Type.Record(Type.String(), Type.String())),
  },
  { $id: 'WebServer' },
);

/** TestRail connection. The API key is kept in the OS keychain, not here. */
export const TestRailConfig = Obj(
  {
    url: Type.String({ description: 'e.g. https://yourcompany.testrail.io' }),
    username: Type.String({ description: 'TestRail login email' }),
    projectId: Type.Integer({ minimum: 1 }),
    suiteId: Type.Optional(
      Type.Integer({ minimum: 1, description: 'Needed for projects with several suites' }),
    ),
    sectionId: Type.Optional(
      Type.Integer({ minimum: 1, description: 'Where new test cases are created' }),
    ),
    secretName: Type.Optional(Type.String({ description: 'Keychain name of the API key' })),
  },
  { $id: 'TestRailConfig' },
);

/** One column of the step table in test case documents. */
export const DocField = StringEnum(
  [
    'step',
    'action',
    'description',
    'data',
    'target',
    'expected',
    'actual',
    'status',
    'screenshot',
    'url',
    'time',
    'duration',
    'notes',
    'custom',
  ],
  { $id: 'DocField' },
);
export const DocColumn = Obj(
  {
    field: DocField,
    label: Type.Optional(
      Type.String({ description: 'Column heading (default depends on the field)' }),
    ),
  },
  { $id: 'DocColumn', description: '`custom` columns are left empty, to fill in by hand' },
);
/** Layout of exported test case documents (Word, PDF, Excel, HTML). */
export const DocTemplate = Obj(
  {
    title: Type.Optional(Type.String({ description: 'Document title' })),
    columns: Type.Optional(Type.Array(DocColumn, { description: 'Step table columns, in order' })),
    details: Type.Optional(
      Type.Boolean({ description: 'Show each test’s id, priority, tags… (default true)' }),
    ),
    environment: Type.Optional(
      Type.Boolean({ description: 'Show browser, OS, time zone of the run (default true)' }),
    ),
  },
  { $id: 'DocTemplate' },
);

export const ProjectManifest = Obj(
  {
    schemaVersion: Type.Integer({ minimum: 1 }),
    name: Type.String(),
    baseUrl: Type.Optional(
      Type.String({ description: 'Relative navigate URLs resolve against this' }),
    ),
    webServer: Type.Optional(WebServer),
    defaults: Type.Optional(
      Obj({
        timeoutMs: Type.Optional(Type.Integer({ minimum: 0 })),
        screenshots: Type.Optional(ScreenshotMode),
      }),
    ),
    customFields: Type.Optional(Type.Array(CustomFieldDef)),
    requirements: Type.Optional(Type.Array(RequirementDef)),
    variables: Type.Optional(
      Type.Record(Type.String(), Type.String(), { description: 'Project-scope variables' }),
    ),
    environments: Type.Optional(Type.Array(Environment)),
    mocks: Type.Optional(Type.Array(MockRule, { description: 'Project-wide network route mocks' })),
    plans: Type.Optional(
      Type.Array(TestPlan, { description: 'Saved test execution plans and schedules' }),
    ),
    notifications: Type.Optional(NotifyConfig),
    tracker: Type.Optional(IssueTrackerConfig),
    document: Type.Optional(DocTemplate),
    testrail: Type.Optional(TestRailConfig),
  },
  { $id: 'ProjectManifest' },
);

// ---------------------------------------------------------------- step results

export const Box = Obj(
  { x: Type.Number(), y: Type.Number(), width: Type.Number(), height: Type.Number() },
  { $id: 'Box', description: 'Element box in viewport CSS px' },
);

export const StepStatus = StringEnum(['passed', 'failed', 'skipped'], { $id: 'StepStatus' });
export const StepErrorKind = StringEnum(
  [
    'timeout',
    'notFound',
    'ambiguous',
    'assertion',
    'navigation',
    'script',
    'invalidStep',
    'internal',
  ],
  { $id: 'StepErrorKind' },
);

export const StepError = Obj(
  {
    kind: StepErrorKind,
    message: Type.String(),
    expected: Type.Optional(Type.String()),
    actual: Type.Optional(Type.String()),
  },
  { $id: 'StepError' },
);

export const StepResult = Obj(
  {
    status: StepStatus,
    durationMs: Type.Number(),
    url: Type.String({ description: 'Page URL after the step' }),
    error: Type.Optional(StepError),
    box: Type.Optional(Box),
    matchedCount: Type.Optional(Type.Integer({ minimum: 0 })),
    healedWith: Type.Optional(
      Type.Integer({ minimum: 0, description: 'Index of the fallback locator used' }),
    ),
    screenshotPath: Type.Optional(Type.String()),
    domSnapshotPath: Type.Optional(
      Type.String({ description: 'HTML DOM snapshot saved when the step failed' }),
    ),
    visualActualPath: Type.Optional(Type.String()),
    visualBaselinePath: Type.Optional(Type.String()),
    visualDiffPath: Type.Optional(Type.String()),
    visualDiffPercent: Type.Optional(Type.Number()),
    output: Type.Optional(Type.String({ description: 'evaluate: JSON of the returned value' })),
    skipReason: Type.Optional(Type.String()),
  },
  { $id: 'StepResult' },
);

export const StepContext = Obj(
  {
    baseUrl: Type.Optional(Type.String()),
    defaultTimeoutMs: Type.Integer({ minimum: 0 }),
    highlightMs: Type.Integer({ minimum: 0, description: 'Pause after highlighting the target' }),
    screenshot: ScreenshotMode,
    domSnapshotOnFailure: Type.Optional(Type.Boolean()),
    artifactDir: Type.Optional(Type.String({ description: 'Absolute dir for screenshots' })),
    baselineDir: Type.Optional(Type.String({ description: 'Absolute dir for visual baselines' })),
  },
  { $id: 'StepContext' },
);

export type Locator = Static<typeof Locator>;
export type Step = Static<typeof Step>;
export type StepAction = Static<typeof StepAction>;
export type Assertion = Static<typeof Assertion>;
export type AssertionType = Static<typeof AssertionType>;
export type StepOptions = Static<typeof StepOptions>;
export type TestCase = Static<typeof TestCase>;
export type ProjectManifest = Static<typeof ProjectManifest>;
export type DocField = Static<typeof DocField>;
export type DocColumn = Static<typeof DocColumn>;
export type DocTemplate = Static<typeof DocTemplate>;
export type TestRailConfig = Static<typeof TestRailConfig>;
export type Box = Static<typeof Box>;
export type StepResult = Static<typeof StepResult>;
export type StepError = Static<typeof StepError>;
export type StepErrorKind = Static<typeof StepErrorKind>;
export type StepContext = Static<typeof StepContext>;
export type ScreenshotMode = Static<typeof ScreenshotMode>;

/** Top-level documents emitted to the schema even if no message references them. */
// ---------------------------------------------------------------- authoring

export const ElementInfo = Obj(
  {
    tag: Type.String(),
    role: Type.Optional(Type.String()),
    name: Type.Optional(Type.String()),
    text: Type.Optional(Type.String({ description: 'Visible text, truncated' })),
    value: Type.Optional(Type.String({ description: 'Current value of form fields' })),
    checked: Type.Optional(Type.Boolean()),
    box: Type.Optional(Box),
  },
  { $id: 'ElementInfo' },
);

export const LocatorSuggestion = Obj(
  {
    locator: Locator,
    count: Type.Integer({ minimum: 0, description: 'Elements matched (with nth applied)' }),
    score: Type.Number({ description: 'Higher is better' }),
    validated: Type.Boolean({ description: 'Verified with Playwright against the live page' }),
  },
  { $id: 'LocatorSuggestion' },
);

export const ImportedTest = Obj(
  {
    title: Type.String(),
    steps: Type.Array(Step),
    tags: Type.Optional(Type.Array(Type.String())),
    description: Type.Optional(Type.String()),
    type: Type.Optional(TestKind),
    rows: Type.Optional(
      Type.Array(Type.Record(Type.String(), Type.String()), { description: 'Data rows' }),
    ),
  },
  { $id: 'ImportedTest' },
);

export type ElementInfo = Static<typeof ElementInfo>;
export type LocatorSuggestion = Static<typeof LocatorSuggestion>;
export type ImportedTest = Static<typeof ImportedTest>;

export type CustomFieldDef = Static<typeof CustomFieldDef>;
export type Environment = Static<typeof Environment>;
export type DataSource = Static<typeof DataSource>;
export type WebServer = Static<typeof WebServer>;
export type FolderMeta = Static<typeof FolderMeta>;
export type MockRule = Static<typeof MockRule>;
export type Region = Static<typeof Region>;
export type HttpMethod = Static<typeof HttpMethod>;
export type ApiAuth = Static<typeof ApiAuth>;
export type ApiRequest = Static<typeof ApiRequest>;
export type A11yImpact = Static<typeof A11yImpact>;
export type PerfBudget = Static<typeof PerfBudget>;
export type NotifyConfig = Static<typeof NotifyConfig>;
export type TrackerKind = Static<typeof TrackerKind>;
export type IssueTrackerConfig = Static<typeof IssueTrackerConfig>;
export type TestPlan = Static<typeof TestPlan>;

export const MODEL_ROOTS: TSchema[] = [TestCase, ProjectManifest, StepResult, FolderMeta];
