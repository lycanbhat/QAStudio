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
  ],
  { $id: 'AssertionType' },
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
      Type.String({ description: 'setVariable / evaluate: store the result in this variable' }),
    ),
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

export const ProjectManifest = Obj(
  {
    schemaVersion: Type.Integer({ minimum: 1 }),
    name: Type.String(),
    baseUrl: Type.Optional(
      Type.String({ description: 'Relative navigate URLs resolve against this' }),
    ),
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
    artifactDir: Type.Optional(Type.String({ description: 'Absolute dir for screenshots' })),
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
  { title: Type.String(), steps: Type.Array(Step) },
  { $id: 'ImportedTest' },
);

export type ElementInfo = Static<typeof ElementInfo>;
export type LocatorSuggestion = Static<typeof LocatorSuggestion>;
export type ImportedTest = Static<typeof ImportedTest>;

export type CustomFieldDef = Static<typeof CustomFieldDef>;
export type Environment = Static<typeof Environment>;
export type DataSource = Static<typeof DataSource>;
export type FolderMeta = Static<typeof FolderMeta>;

export const MODEL_ROOTS: TSchema[] = [TestCase, ProjectManifest, StepResult, FolderMeta];
