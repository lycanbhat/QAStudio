//! Minimal zero-dependency 5-field cron expression parser and matcher.
//! Supports `*`, `*/step`, single values, ranges (`1-5`), and comma-separated lists.

use thiserror::Error;

#[derive(Debug, Error)]
#[error("Invalid cron expression: {0}")]
pub struct CronError(String);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronField {
    allowed: Vec<bool>,
    min: u32,
}

impl CronField {
    fn parse(spec: &str, min: u32, max: u32, wrap_seven: bool) -> Result<Self, CronError> {
        let size = (max - min + 1) as usize;
        let mut allowed = vec![false; size];
        for part in spec.split(',') {
            let part = part.trim();
            if part.is_empty() {
                return Err(CronError(format!("empty field in '{spec}'")));
            }
            let (range_part, step) = if let Some((lhs, rhs)) = part.split_once('/') {
                let s: u32 = rhs.parse().map_err(|_| CronError(format!("bad step '{rhs}'")))?;
                if s == 0 {
                    return Err(CronError("step cannot be 0".into()));
                }
                (lhs, s)
            } else {
                (part, 1)
            };

            let (start, end) = if range_part == "*" {
                (min, max)
            } else if let Some((a, b)) = range_part.split_once('-') {
                let sa: u32 = a.parse().map_err(|_| CronError(format!("bad value '{a}'")))?;
                let sb: u32 = b.parse().map_err(|_| CronError(format!("bad value '{b}'")))?;
                if sa > sb || sa < min || sb > max + u32::from(wrap_seven) {
                    return Err(CronError(format!("out-of-range '{range_part}'")));
                }
                (sa, sb)
            } else {
                let v: u32 =
                    range_part.parse().map_err(|_| CronError(format!("bad value '{range_part}'")))?;
                if v < min || v > max + u32::from(wrap_seven) {
                    return Err(CronError(format!("out-of-range '{v}'")));
                }
                (v, v)
            };

            let mut cur = start;
            while cur <= end {
                let normalized = if wrap_seven && cur == 7 { 0 } else { cur };
                if normalized >= min && normalized <= max {
                    allowed[(normalized - min) as usize] = true;
                }
                cur += step;
            }
        }
        Ok(Self { allowed, min })
    }

    fn matches(&self, val: u32) -> bool {
        if val < self.min {
            return false;
        }
        self.allowed.get((val - self.min) as usize).copied().unwrap_or(false)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronExpr {
    minute: CronField,
    hour: CronField,
    dom: CronField,
    month: CronField,
    dow: CronField,
}

impl CronExpr {
    pub fn parse(expr: &str) -> Result<Self, CronError> {
        let fields: Vec<&str> = expr.split_whitespace().collect();
        if fields.len() != 5 {
            return Err(CronError(format!("expected 5 fields, got {}", fields.len())));
        }
        Ok(Self {
            minute: CronField::parse(fields[0], 0, 59, false)?,
            hour: CronField::parse(fields[1], 0, 23, false)?,
            dom: CronField::parse(fields[2], 1, 31, false)?,
            month: CronField::parse(fields[3], 1, 12, false)?,
            dow: CronField::parse(fields[4], 0, 6, true)?,
        })
    }

    /// Match against a Unix epoch timestamp in seconds (plus timezone offset in seconds).
    pub fn matches_epoch(&self, unix_secs: i64, tz_offset_secs: i64) -> bool {
        let adjusted = unix_secs + tz_offset_secs;
        let secs_day = adjusted.rem_euclid(86_400);
        let minute = u32::try_from((secs_day / 60) % 60).unwrap_or(0);
        let hour = u32::try_from(secs_day / 3_600).unwrap_or(0);
        let days = adjusted.div_euclid(86_400);
        // 1970-01-01 was Thursday (4)
        let dow = u32::try_from((days + 4).rem_euclid(7)).unwrap_or(0);
        let (month, dom) = civil_month_day(days);

        self.minute.matches(minute)
            && self.hour.matches(hour)
            && self.dom.matches(dom)
            && self.month.matches(month)
            && self.dow.matches(dow)
    }
}

/// Howard Hinnant's `civil_from_days`: returns `(month 1..=12, day 1..=31)`.
fn civil_month_day(days_since_epoch: i64) -> (u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (u32::try_from(m).unwrap_or(1), u32::try_from(d).unwrap_or(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_matches_cron_expressions() {
        // 2026-11-28T09:15:00Z is a Saturday (dow=6), Nov (11), day 28.
        // Compute exact epoch dynamically via known reference: 2026-01-01 is 20454 days since 1970-01-01.
        // Nov 28 2026 = 20454 + 331 = 20785 days. 20785 * 86400 + 9 * 3600 + 15 * 60 = 1795857300.
        let ts = 1_795_857_300_i64;
        assert!(CronExpr::parse("15 9 28 11 6").unwrap().matches_epoch(ts, 0));
        assert!(CronExpr::parse("*/15 8-10 * * 0,6").unwrap().matches_epoch(ts, 0));
        assert!(!CronExpr::parse("*/15 9 * * 1-5").unwrap().matches_epoch(ts, 0));
        assert!(CronExpr::parse("*/15 * * * 7").unwrap().matches_epoch(ts + 86_400, 0));
        assert!(CronExpr::parse("bad").is_err());
        assert!(CronExpr::parse("* * * * * *").is_err());
    }
}
