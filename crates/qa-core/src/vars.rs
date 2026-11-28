//! `{{variable}}` substitution, fake-data generators and secret masking.
//!
//! Precedence (later wins): global → project → environment (+ secrets) → data row →
//! test → values set during the run (`setVariable`, `evaluate` with `options.variable`).

use std::collections::BTreeMap;

use qa_protocol::Step;
use rand::Rng;
use rand::seq::IndexedRandom;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("unknown variable{} {}", if .0.len() > 1 { "s" } else { "" }, .0.iter().map(|n| format!("{{{{{n}}}}}")).collect::<Vec<_>>().join(", "))]
pub struct MissingVars(pub Vec<String>);

#[derive(Debug, Clone, Default)]
pub struct Vars {
    map: BTreeMap<String, String>,
    /// Values to hide in logs and results.
    secrets: Vec<String>,
}

const FIRST: &[&str] = &[
    "Ada",
    "Grace",
    "Alan",
    "Katherine",
    "Linus",
    "Margaret",
    "Tim",
    "Barbara",
    "Edsger",
    "Radia",
    "Hedy",
    "Dennis",
];
const LAST: &[&str] = &[
    "Lovelace", "Hopper", "Turing", "Johnson", "Torvalds", "Hamilton", "Lee", "Liskov", "Dijkstra",
    "Perlman", "Lamarr", "Ritchie",
];
const WORDS: &[&str] =
    &["alpha", "bravo", "cobalt", "delta", "ember", "falcon", "garnet", "harbor", "indigo", "juniper"];
const CITIES: &[&str] = &["Pune", "London", "Lisbon", "Austin", "Osaka", "Nairobi", "Toronto", "Berlin"];

fn pick(list: &[&str]) -> String {
    list.choose(&mut rand::rng()).copied().unwrap_or("x").to_string()
}

fn uuid4() -> String {
    uuid::Uuid::from_bytes(rand::rng().random::<[u8; 16]>()).to_string()
}

fn today_plus(days: i64) -> String {
    let now = std::time::SystemTime::now()
        + std::time::Duration::from_secs(u64::try_from(days.max(0)).unwrap_or(0) * 86_400);
    humantime::format_rfc3339_seconds(now).to_string().chars().take(10).collect()
}

/// `$fake.x`, `$uuid`, `$now`, `$timestamp`, `$today`. None if not a generator.
fn generate(expr: &str) -> Option<String> {
    let mut rng = rand::rng();
    Some(match expr {
        "$uuid" | "$fake.uuid" => uuid4(),
        "$now" => humantime::format_rfc3339_seconds(std::time::SystemTime::now()).to_string(),
        "$timestamp" => crate::store::now_ms().to_string(),
        "$today" | "$fake.date" => today_plus(0),
        "$fake.futureDate" => today_plus(rng.random_range(1..365)),
        "$fake.firstName" => pick(FIRST),
        "$fake.lastName" => pick(LAST),
        "$fake.name" => format!("{} {}", pick(FIRST), pick(LAST)),
        "$fake.email" => {
            format!(
                "{}.{}{}@example.com",
                pick(FIRST).to_lowercase(),
                pick(LAST).to_lowercase(),
                rng.random_range(100..9999)
            )
        }
        "$fake.phone" => format!("+1-555-{:03}-{:04}", rng.random_range(0..1000), rng.random_range(0..10000)),
        "$fake.number" => rng.random_range(1..1000).to_string(),
        "$fake.word" => pick(WORDS),
        "$fake.city" => pick(CITIES),
        "$fake.zip" => format!("{:05}", rng.random_range(10000..99999)),
        "$fake.company" => format!(
            "{} {}",
            pick(LAST),
            ["Labs", "Systems", "& Co", "Industries"].choose(&mut rng).copied().unwrap_or("Labs")
        ),
        _ => return None,
    })
}

/// Names of every generator, for UI hints.
pub const GENERATORS: &[&str] = &[
    "$fake.name",
    "$fake.firstName",
    "$fake.lastName",
    "$fake.email",
    "$fake.phone",
    "$fake.number",
    "$fake.word",
    "$fake.city",
    "$fake.zip",
    "$fake.company",
    "$fake.date",
    "$fake.futureDate",
    "$uuid",
    "$now",
    "$today",
    "$timestamp",
];

impl Vars {
    pub fn new() -> Self {
        Self::default()
    }

    /// Add a layer (later layers win).
    pub fn extend<K: Into<String>, V: Into<String>>(
        &mut self,
        layer: impl IntoIterator<Item = (K, V)>,
    ) -> &mut Self {
        for (k, v) in layer {
            self.map.insert(k.into(), v.into());
        }
        self
    }

    pub fn set(&mut self, name: impl Into<String>, value: impl Into<String>) {
        self.map.insert(name.into(), value.into());
    }

    /// A secret: usable like any variable, masked in results.
    pub fn set_secret(&mut self, name: impl Into<String>, value: impl Into<String>) {
        let v = value.into();
        if v.chars().count() >= 3 {
            self.secrets.push(v.clone());
        }
        self.map.insert(name.into(), v);
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.map.get(name).map(String::as_str)
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.map.keys().map(String::as_str)
    }

    /// Replace `{{ name }}` and generators. `\{{` is a literal `{{`.
    pub fn resolve_str(&self, s: &str) -> Result<String, MissingVars> {
        if !s.contains("{{") {
            return Ok(s.to_string());
        }
        let mut out = String::with_capacity(s.len());
        let mut missing = vec![];
        let mut rest = s;
        while let Some(start) = rest.find("{{") {
            if start > 0 && rest.as_bytes()[start - 1] == b'\\' {
                out.push_str(&rest[..start - 1]);
                out.push_str("{{");
                rest = &rest[start + 2..];
                continue;
            }
            out.push_str(&rest[..start]);
            let after = &rest[start + 2..];
            let Some(end) = after.find("}}") else {
                out.push_str(&rest[start..]);
                rest = "";
                break;
            };
            let name = after[..end].trim();
            match self.map.get(name).cloned().or_else(|| generate(name)) {
                Some(v) => out.push_str(&v),
                None => {
                    if !missing.iter().any(|m| m == name) {
                        missing.push(name.to_string());
                    }
                }
            }
            rest = &after[end + 2..];
        }
        out.push_str(rest);
        if missing.is_empty() { Ok(out) } else { Err(MissingVars(missing)) }
    }

    fn resolve_value(&self, v: Value, missing: &mut Vec<String>) -> Value {
        match v {
            Value::String(s) => match self.resolve_str(&s) {
                Ok(r) => Value::String(r),
                Err(MissingVars(m)) => {
                    missing.extend(m);
                    Value::String(s)
                }
            },
            Value::Array(a) => Value::Array(a.into_iter().map(|x| self.resolve_value(x, missing)).collect()),
            Value::Object(o) => Value::Object(
                o.into_iter()
                    .map(|(k, x)| {
                        // Ids and descriptions are never substituted (descriptions keep the
                        // template so logs don't leak values).
                        if k == "id" || k == "description" {
                            (k, x)
                        } else {
                            (k, self.resolve_value(x, missing))
                        }
                    })
                    .collect(),
            ),
            other => other,
        }
    }

    /// Substitute every string field of a step (except `id` and `description`).
    pub fn resolve_step(&self, step: &Step) -> Result<Step, MissingVars> {
        let v = serde_json::to_value(step).unwrap_or(Value::Null);
        let mut missing = vec![];
        let resolved = self.resolve_value(v, &mut missing);
        if !missing.is_empty() {
            missing.dedup();
            return Err(MissingVars(missing));
        }
        serde_json::from_value(resolved)
            .map_err(|e| MissingVars(vec![format!("(invalid step after substitution: {e})")]))
    }

    /// Hide secret values in text shown to people.
    pub fn mask(&self, s: &str) -> String {
        let mut out = s.to_string();
        for secret in &self.secrets {
            out = out.replace(secret.as_str(), "••••••");
        }
        out
    }

    pub fn has_secrets(&self) -> bool {
        !self.secrets.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn substitutes_layers_and_reports_missing() {
        let mut v = Vars::new();
        v.extend([("host", "a"), ("user", "global")]);
        v.extend([("user", "env")]);
        assert_eq!(v.resolve_str("https://{{host}}/{{ user }}").unwrap(), "https://a/env");
        assert_eq!(v.resolve_str("no vars").unwrap(), "no vars");
        assert_eq!(v.resolve_str(r"literal \{{user}}").unwrap(), "literal {{user}}");
        assert_eq!(v.resolve_str("unclosed {{user").unwrap(), "unclosed {{user");
        let e = v.resolve_str("{{x}} {{y}} {{x}}").unwrap_err();
        assert_eq!(e, MissingVars(vec!["x".into(), "y".into()]));
        assert_eq!(e.to_string(), "unknown variables {{x}}, {{y}}");
    }

    #[test]
    fn generators_produce_plausible_values() {
        let v = Vars::new();
        let email = v.resolve_str("{{$fake.email}}").unwrap();
        assert!(email.ends_with("@example.com") && email.contains('.'), "{email}");
        assert_eq!(v.resolve_str("{{$uuid}}").unwrap().len(), 36);
        assert_ne!(v.resolve_str("{{$uuid}}").unwrap(), v.resolve_str("{{$uuid}}").unwrap());
        assert_eq!(v.resolve_str("{{$today}}").unwrap().len(), 10);
        assert!(v.resolve_str("{{$fake.nope}}").is_err());
        for g in GENERATORS {
            assert!(v.resolve_str(&format!("{{{{{g}}}}}")).is_ok(), "{g}");
        }
    }

    #[test]
    fn resolves_steps_and_masks_secrets() {
        let mut v = Vars::new();
        v.extend([("name", "Sign in"), ("base", "/login")]);
        v.set_secret("pw", "hunter22");
        let step: Step = serde_json::from_value(serde_json::json!({
            "id": "{{keep}}", "action": "fill", "description": "Type {{pw}}",
            "target": {"by": "role", "role": "button", "name": "{{name}}"}, "value": "{{pw}}"
        }))
        .unwrap();
        let r = v.resolve_step(&step).unwrap();
        assert_eq!(r.id, "{{keep}}");
        assert_eq!(r.description.as_deref(), Some("Type {{pw}}"));
        assert_eq!(r.value.as_deref(), Some("hunter22"));
        assert!(
            matches!(r.target, Some(qa_protocol::Locator::Role { ref name, .. }) if name.as_deref() == Some("Sign in"))
        );
        assert_eq!(v.mask("Expected hunter22 got x"), "Expected •••••• got x");
        let bad: Step =
            serde_json::from_value(serde_json::json!({"id": "a", "action": "navigate", "value": "{{nope}}"}))
                .unwrap();
        assert_eq!(v.resolve_step(&bad).unwrap_err(), MissingVars(vec!["nope".into()]));
    }
}
