//! Reusable sub-flows: `runTest` steps are replaced by the called test's steps
//! before a run, so every step is recorded and debuggable like any other.

use qa_protocol::{Step, StepAction, TestCase};

use crate::model::step_label;

pub const MAX_DEPTH: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FlowError {
    #[error("runTest step {step} has no test id")]
    NoTarget { step: String },
    #[error("test {0} not found (used by a runTest step)")]
    NotFound(String),
    #[error("sub-flows call each other in a loop: {0}")]
    Cycle(String),
    #[error("sub-flows nested deeper than {MAX_DEPTH} levels")]
    TooDeep,
}

/// Expand `runTest` steps recursively. Called steps get ids `<caller>.<id>` and a
/// description prefixed with the called test's title.
pub fn expand(case: &TestCase, load: &dyn Fn(&str) -> Option<TestCase>) -> Result<Vec<Step>, FlowError> {
    fn go(
        steps: &[Step],
        stack: &mut Vec<String>,
        load: &dyn Fn(&str) -> Option<TestCase>,
        prefix: &str,
        title: Option<&str>,
    ) -> Result<Vec<Step>, FlowError> {
        if stack.len() > MAX_DEPTH {
            return Err(FlowError::TooDeep);
        }
        let mut out = vec![];
        for s in steps {
            let id = if prefix.is_empty() { s.id.clone() } else { format!("{prefix}.{}", s.id) };
            if matches!(s.action, StepAction::RunTest) && s.enabled != Some(false) {
                let target = s
                    .value
                    .clone()
                    .filter(|v| !v.trim().is_empty())
                    .ok_or_else(|| FlowError::NoTarget { step: s.id.clone() })?;
                let target = target.trim().to_string();
                if stack.contains(&target) {
                    stack.push(target);
                    return Err(FlowError::Cycle(stack.join(" → ")));
                }
                let child = load(&target).ok_or_else(|| FlowError::NotFound(target.clone()))?;
                stack.push(target);
                out.extend(go(&child.steps, stack, load, &id, Some(&child.title))?);
                stack.pop();
                continue;
            }
            let mut c = s.clone();
            c.id = id;
            if let Some(t) = title {
                c.description = Some(format!("{t} › {}", step_label(s)));
            }
            out.push(c);
        }
        Ok(out)
    }
    let mut stack = vec![case.id.clone()];
    go(&case.steps, &mut stack, load, "", None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn tc(id: &str, steps: serde_json::Value) -> TestCase {
        serde_json::from_value(
            serde_json::json!({"schemaVersion": 1, "id": id, "title": format!("T {id}"), "steps": steps}),
        )
        .unwrap()
    }

    #[test]
    fn expands_nested_flows_and_detects_cycles() {
        let login = tc(
            "LOGIN",
            serde_json::json!([
                {"id": "go", "action": "navigate", "value": "/login"},
                {"id": "sub", "action": "runTest", "value": "CREDS"}
            ]),
        );
        let creds = tc(
            "CREDS",
            serde_json::json!([{"id": "fill", "action": "fill", "target": {"by": "label", "text": "Email"}, "value": "a"}]),
        );
        let main = tc(
            "MAIN",
            serde_json::json!([
                {"id": "l", "action": "runTest", "value": "LOGIN"},
                {"id": "skip", "action": "runTest", "value": "NOPE", "enabled": false},
                {"id": "done", "action": "assert", "assert": {"type": "urlContains", "value": "/home"}}
            ]),
        );
        let all: HashMap<String, TestCase> = [login, creds].into_iter().map(|t| (t.id.clone(), t)).collect();
        let load = |id: &str| all.get(id).cloned();
        let steps = expand(&main, &load).unwrap();
        assert_eq!(
            steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["l.go", "l.sub.fill", "skip", "done"]
        );
        assert_eq!(steps[0].description.as_deref(), Some("T LOGIN › Navigate to /login"));
        assert_eq!(steps[1].description.as_deref(), Some("T CREDS › Fill field \"Email\" with \"a\""));

        let a = tc("A", serde_json::json!([{"id": "x", "action": "runTest", "value": "B"}]));
        let b = tc("B", serde_json::json!([{"id": "y", "action": "runTest", "value": "A"}]));
        let ab: HashMap<String, TestCase> = [a.clone(), b].into_iter().map(|t| (t.id.clone(), t)).collect();
        assert_eq!(
            expand(&a, &|id: &str| ab.get(id).cloned()).unwrap_err(),
            FlowError::Cycle("A → B → A".into())
        );
        let missing = tc("M", serde_json::json!([{"id": "x", "action": "runTest", "value": "ZZ"}]));
        assert_eq!(expand(&missing, &load).unwrap_err(), FlowError::NotFound("ZZ".into()));
        let empty = tc("E", serde_json::json!([{"id": "x", "action": "runTest"}]));
        assert!(matches!(expand(&empty, &load), Err(FlowError::NoTarget { .. })));
    }
}
