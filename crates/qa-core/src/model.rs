//! Helpers over the generated test model types.

use qa_protocol::{Assertion, AssertionType, Locator, Step, StepAction};

/// The serialized (camelCase) name of an enum value, e.g. `StepAction::RightClick` -> "rightClick".
pub fn wire_name<T: serde::Serialize>(v: &T) -> String {
    serde_json::to_value(v).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default()
}

fn q(s: &str) -> String {
    format!("\"{s}\"")
}

/// Short human-readable locator, e.g. `button "Sign in"`.
pub fn describe_locator(l: &Locator) -> String {
    let (base, nth) = match l {
        Locator::Role { role, name, nth, .. } => {
            (name.as_ref().map_or_else(|| role.clone(), |n| format!("{role} {}", q(n))), nth)
        }
        Locator::Text { text, nth, .. } => (q(text), nth),
        Locator::Label { text, nth, .. } => (format!("field {}", q(text)), nth),
        Locator::Placeholder { text, nth, .. } => (format!("placeholder {}", q(text)), nth),
        Locator::AltText { text, nth, .. } => (format!("image {}", q(text)), nth),
        Locator::Title { text, nth, .. } => (format!("title {}", q(text)), nth),
        Locator::TestId { test_id, nth } => (format!("testId {}", q(test_id)), nth),
        Locator::Css { selector, nth } => (format!("css {selector}"), nth),
        Locator::Xpath { selector, nth } => (format!("xpath {selector}"), nth),
    };
    match nth {
        Some(n) => format!("{base} (#{n})"),
        None => base,
    }
}

fn is_secret(l: &Locator) -> bool {
    let text = match l {
        Locator::Label { text, .. } | Locator::Placeholder { text, .. } => text,
        Locator::Css { selector, .. } | Locator::Xpath { selector, .. } => selector,
        Locator::TestId { test_id, .. } => test_id,
        _ => return false,
    };
    let t = text.to_lowercase();
    t.contains("password") || t.contains("secret") || t.contains("token")
}

pub fn describe_assertion(a: &Assertion, step_target: Option<&Locator>) -> String {
    let target = a.target.as_ref().or(step_target).map(describe_locator);
    let value = a.value.as_deref().map(q).unwrap_or_default();
    let neg = if a.not == Some(true) { "not " } else { "" };
    let phrase = match a.type_ {
        AssertionType::Visible => format!("is {neg}visible"),
        AssertionType::Hidden => format!("is {neg}hidden"),
        AssertionType::Enabled => format!("is {neg}enabled"),
        AssertionType::Disabled => format!("is {neg}disabled"),
        AssertionType::Checked => format!("is {neg}checked"),
        AssertionType::Unchecked => format!("is {neg}unchecked"),
        AssertionType::Editable => format!("is {neg}editable"),
        AssertionType::Focused => format!("is {neg}focused"),
        AssertionType::TextEquals => format!("text {neg}equals {value}"),
        AssertionType::TextContains => format!("text {neg}contains {value}"),
        AssertionType::TextMatches => format!("text {neg}matches {}", a.value.as_deref().unwrap_or("")),
        AssertionType::ValueEquals => format!("value {neg}equals {value}"),
        AssertionType::AttributeEquals | AssertionType::AttributeContains => format!(
            "{} {neg}{} {value}",
            a.attribute.as_deref().unwrap_or("attribute"),
            if matches!(a.type_, AssertionType::AttributeEquals) { "equals" } else { "contains" }
        ),
        AssertionType::Count => {
            format!(
                "count {neg}is {}",
                a.count.map_or_else(|| a.value.clone().unwrap_or_default(), |c| c.to_string())
            )
        }
        AssertionType::UrlEquals => return format!("URL {neg}equals {value}"),
        AssertionType::UrlContains => return format!("URL {neg}contains {value}"),
        AssertionType::UrlMatches => return format!("URL {neg}matches {}", a.value.as_deref().unwrap_or("")),
        AssertionType::TitleEquals => return format!("title {neg}equals {value}"),
        AssertionType::TitleContains => return format!("title {neg}contains {value}"),
        AssertionType::ScreenshotMatch => {
            return format!("matches baseline {}", a.baseline.as_deref().unwrap_or("screenshot"));
        }
        AssertionType::ApiStatus => return format!("API status {neg}is {value}"),
        AssertionType::ApiBodyContains => return format!("API body {neg}contains {value}"),
        AssertionType::ApiJsonPath => {
            return format!("API {} {neg}equals {value}", a.attribute.as_deref().unwrap_or("JSON"));
        }
    };
    match target {
        Some(t) => format!("{t} {phrase}"),
        None => phrase,
    }
}

/// One-line label for a step, used in the step log, DB and reports.
pub fn step_label(step: &Step) -> String {
    if let Some(d) = step.description.as_ref().filter(|d| !d.trim().is_empty()) {
        return d.clone();
    }
    let t = step.target.as_ref().map(describe_locator).unwrap_or_else(|| "page".into());
    let v = step.value.clone().unwrap_or_default();
    let shown = if step.target.as_ref().is_some_and(is_secret) {
        "••••••".to_string()
    } else {
        v.clone()
    };
    match step.action {
        StepAction::Navigate => format!("Navigate to {v}"),
        StepAction::GoBack => "Go back".into(),
        StepAction::GoForward => "Go forward".into(),
        StepAction::Reload => "Reload".into(),
        StepAction::Click => format!("Click {t}"),
        StepAction::Dblclick => format!("Double-click {t}"),
        StepAction::RightClick => format!("Right-click {t}"),
        StepAction::Hover => format!("Hover {t}"),
        StepAction::Fill => format!("Fill {t} with {}", q(&shown)),
        StepAction::Type => format!("Type {} into {t}", q(&shown)),
        StepAction::Press if step.target.is_some() => format!("Press {v} in {t}"),
        StepAction::Press => format!("Press {v}"),
        StepAction::SelectOption => format!("Select {} in {t}", q(&v)),
        StepAction::Check => format!("Check {t}"),
        StepAction::Uncheck => format!("Uncheck {t}"),
        StepAction::Scroll if step.target.is_some() => format!("Scroll to {t}"),
        StepAction::Scroll => format!("Scroll by {}", if v.is_empty() { "0,600" } else { &v }),
        StepAction::Wait => format!("Wait {v} ms"),
        StepAction::WaitFor => format!(
            "Wait for {t} to be {}",
            step.options.as_ref().and_then(|o| o.state.as_ref()).map_or_else(|| "visible".into(), wire_name)
        ),
        StepAction::WaitForUrl => format!("Wait for URL {}", q(&v)),
        StepAction::WaitForLoadState => format!(
            "Wait for {}",
            step.options
                .as_ref()
                .and_then(|o| o.load_state.as_ref())
                .map_or_else(|| "load".into(), wire_name)
        ),
        StepAction::Evaluate => "Run script".into(),
        StepAction::Assert => match &step.assert {
            Some(a) => format!("Assert {}", describe_assertion(a, step.target.as_ref())),
            None => "Assert".into(),
        },
        StepAction::Playwright => "Run Playwright code".into(),
        StepAction::SetVariable => {
            let var = step.options.as_ref().and_then(|o| o.variable.clone()).unwrap_or_else(|| "?".into());
            match &step.target {
                Some(_) => format!("Set {{{{{var}}}}} from {t}"),
                None => format!("Set {{{{{var}}}}} = {}", q(&v)),
            }
        }
        StepAction::RunTest => format!("Run test {v}"),
        StepAction::CallApi => {
            let m = step.options.as_ref().and_then(|o| o.api.as_ref()).map_or("GET", |a| match a.method {
                qa_protocol::HttpMethod::Get => "GET",
                qa_protocol::HttpMethod::Post => "POST",
                qa_protocol::HttpMethod::Put => "PUT",
                qa_protocol::HttpMethod::Patch => "PATCH",
                qa_protocol::HttpMethod::Delete => "DELETE",
                qa_protocol::HttpMethod::Head => "HEAD",
                qa_protocol::HttpMethod::Options => "OPTIONS",
            });
            format!("API {m} {v}")
        }
        StepAction::A11yScan => {
            if v.is_empty() {
                "Accessibility scan".into()
            } else {
                format!("Accessibility scan ({v})")
            }
        }
        StepAction::PerfCheck => "Performance check".into(),
        StepAction::Manual => {
            format!("Manual: {}", step.expected.clone().unwrap_or_else(|| "check by hand".into()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(json: serde_json::Value) -> Step {
        serde_json::from_value(json).unwrap()
    }

    /// Same fixture as packages/codegen/test/labels.json: Rust and TS labels must agree.
    #[test]
    fn labels_match_typescript() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../packages/codegen/test/labels.json")).unwrap();
        assert!(cases.len() > 10);
        for c in cases {
            let s: Step = serde_json::from_value(c["step"].clone()).unwrap();
            assert_eq!(step_label(&s), c["label"].as_str().unwrap());
        }
    }

    #[test]
    fn labels() {
        let s = step(
            serde_json::json!({"id":"a","action":"click","target":{"by":"role","role":"button","name":"Sign in"}}),
        );
        assert_eq!(step_label(&s), r#"Click button "Sign in""#);
        let s = step(
            serde_json::json!({"id":"a","action":"fill","target":{"by":"label","text":"Password"},"value":"hunter2"}),
        );
        assert_eq!(step_label(&s), r#"Fill field "Password" with "••••••""#);
        let s = step(serde_json::json!({"id":"a","action":"assert",
            "assert":{"type":"textContains","target":{"by":"testId","testId":"msg","nth":1},"value":"Hi","not":true}}));
        assert_eq!(step_label(&s), r#"Assert testId "msg" (#1) text not contains "Hi""#);
        let s =
            step(serde_json::json!({"id":"a","action":"assert","assert":{"type":"urlEquals","value":"/x"}}));
        assert_eq!(step_label(&s), r#"Assert URL equals "/x""#);
        let s = step(serde_json::json!({"id":"a","action":"rightClick","description":"Open menu"}));
        assert_eq!(step_label(&s), "Open menu");
        assert_eq!(wire_name(&StepAction::WaitForUrl), "waitForUrl");
    }
}
