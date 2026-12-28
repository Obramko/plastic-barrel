//! One attempt to lay outlines on a rectangular bed with Sparrow.
//!
//! One JSON request on standard input, one JSON line on standard output; `README.md` has both formats.
//! Whoever wants more copies asks again with a larger count, so stopping between attempts needs no protocol.

use std::cell::Cell;
use std::io::Read;
use std::rc::Rc;
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use jagua_rs::Instant;
use jagua_rs::io::import::Importer;
use jagua_rs::probs::spp::entities::SPSolution;
use jagua_rs::probs::spp::io::ext_repr::ExtSPInstance;
use jagua_rs::probs::spp::io::{export, import_instance};
use rand::SeedableRng;
use rand::rngs::Xoshiro256PlusPlus;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sparrow::config::DEFAULT_SPARROW_CONFIG;
use sparrow::optimizer::optimize;
use sparrow::util::listener::{ReportType, SolutionListener};
use sparrow::util::terminator::Terminator;

/// Share of the time for finding layouts; the rest presses the best one together.
const EXPLORE: f64 = 0.8;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    items: Vec<Item>,
    height: f64,
    /// The attempt ends at the first layout no wider than this; without it, at the end of the time.
    width: Option<f64>,
    spacing: f64,
    /// Degrees; none means any angle.
    rotations: Option<Vec<f64>>,
    seconds: f64,
    seed: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    outline: Vec<(f64, f64)>,
    count: u64,
}

#[derive(Serialize)]
struct Answer {
    width: Option<f64>,
    placements: Vec<Placement>,
}

#[derive(Serialize)]
struct Placement {
    item: u64,
    x: f64,
    y: f64,
    angle: f64,
}

impl Request {
    /// Sparrow keeps the whole spacing to the edges, half around the part and half inside the edge. Half is asked for,
    /// so its strip is larger than the bed by half the spacing on every side.
    fn margin(&self) -> f64 {
        self.spacing / 2.0
    }
}

/// Remembers the last layout that counts and tells the terminator when it is enough.
struct Listener {
    width: Option<f64>,
    best: Option<SPSolution>,
    enough: Rc<Cell<bool>>,
}

impl SolutionListener for Listener {
    fn report(&mut self, kind: ReportType, solution: &SPSolution) {
        let whole = matches!(kind, ReportType::ExplFeas | ReportType::CmprFeas | ReportType::Final);
        // `width` here is that of Sparrow's strip.
        if whole && self.width.is_none_or(|width| f64::from(solution.strip_width()) <= width) {
            self.best = Some(solution.clone());
            self.enough.set(self.width.is_some());
        }
    }
}

struct Stop {
    enough: Rc<Cell<bool>>,
    end: Instant,
    phase_end: Instant,
}

impl Terminator for Stop {
    fn kill(&self) -> bool {
        self.enough.get() || Instant::now() > self.phase_end
    }

    fn new_timeout(&mut self, timeout: Duration) {
        self.phase_end = self.end.min(Instant::now() + timeout);
    }

    fn timeout_at(&self) -> Option<Instant> {
        Some(self.phase_end)
    }
}

impl Request {
    fn check(&self) -> Result<()> {
        let positive = |value: f64| value.is_finite() && value > 0.0;
        ensure!(!self.items.is_empty(), "items: at least one is needed");
        ensure!(positive(self.height), "height must be a positive number");
        ensure!(self.width.is_none_or(positive), "width must be a positive number or null");
        ensure!(self.spacing.is_finite() && self.spacing >= 0.0, "spacing must be a number >= 0");
        ensure!(positive(self.seconds) && self.seconds <= 3600.0, "seconds must be between 0 and 3600");
        if let Some(angles) = &self.rotations {
            ensure!(
                !angles.is_empty() && angles.iter().all(|angle| angle.is_finite()),
                "rotations must hold at least one finite angle, or be null for any angle"
            );
        }
        for (index, item) in self.items.iter().enumerate() {
            ensure!(item.count > 0, "item {index}: count must be at least 1");
            ensure!(item.outline.len() >= 3, "item {index}: an outline needs at least three points");
            ensure!(
                item.outline.iter().all(|(x, y)| x.is_finite() && y.is_finite()),
                "item {index}: the outline has a point that is not finite"
            );
        }
        Ok(())
    }

    /// Whether the item fits an empty bed at one of the angles. Sparrow would only find out by using up the time.
    fn fits(&self, item: &Item) -> bool {
        const ROUNDING: f64 = 1e-4;
        let Some(angles) = &self.rotations else { return true };
        angles.iter().any(|angle| {
            let (sin, cos) = angle.to_radians().sin_cos();
            let extent = |a: f64, b: f64| {
                let along = item.outline.iter().map(|(x, y)| a * x + b * y);
                along.clone().fold(f64::MIN, f64::max) - along.fold(f64::MAX, f64::min) + self.spacing
            };
            extent(sin, cos) <= self.height + ROUNDING
                && self.width.is_none_or(|width| extent(cos, -sin) <= width + ROUNDING)
        })
    }

    fn instance(&self) -> Result<ExtSPInstance> {
        let rotation = match &self.rotations {
            Some(angles) => json!({"mode": "discrete", "angles": angles}),
            None => json!({"mode": "continuous"}),
        };
        let items: Vec<_> = self
            .items
            .iter()
            .enumerate()
            .map(|(index, item)| {
                json!({
                    "id": index,
                    "demand": item.count,
                    "orientation": {"rotation": rotation},
                    "shape": {"type": "simple_polygon", "data": item.outline},
                })
            })
            .collect();
        Ok(serde_json::from_value(json!({
            "name": "bed",
            "strip_height": self.height + 2.0 * self.margin(),
            "min_item_separation": self.spacing,
            "items": items,
        }))?)
    }

    /// The requested angle Sparrow's single-precision one stands for.
    fn angle(&self, found: f64) -> f64 {
        let apart = |angle: f64| ((found - angle + 180.0).rem_euclid(360.0) - 180.0).abs();
        match &self.rotations {
            Some(angles) => angles.iter().copied().min_by(|a, b| apart(*a).total_cmp(&apart(*b))).unwrap_or(found),
            None => found.rem_euclid(360.0),
        }
    }
}

fn lay(request: &Request) -> Result<Answer> {
    let start = Instant::now();
    request.check()?;
    if !request.items.iter().all(|item| request.fits(item)) {
        return Ok(Answer { width: None, placements: vec![] });
    }

    let mut config = DEFAULT_SPARROW_CONFIG;
    config.expl_cfg.separator_config.n_workers = 1;
    config.cmpr_cfg.separator_config.n_workers = 1;
    let time = Duration::from_secs_f64(request.seconds);
    // With a width, looking for layouts may take all the time. Sparrow ends it early near the narrowest possible strip
    // and pressing together finds the last hundredths of a millimetre.
    config.expl_cfg.time_limit = if request.width.is_some() { time } else { time.mul_f64(EXPLORE) };
    config.cmpr_cfg.time_limit = if request.width.is_some() { time } else { time - config.expl_cfg.time_limit };

    let importer = Importer::new(config.cde_config, config.poly_simpl_tolerance, config.narrow_concavity_cutoff_ratio);
    let instance = import_instance(&importer, &request.instance()?)?;
    let enough = Rc::new(Cell::new(false));
    let mut listener = Listener { width: request.width.map(|width| width + 2.0 * request.margin()), best: None, enough: enough.clone() };
    let mut stop = Stop { enough, end: start + time, phase_end: start + time };
    let random = Xoshiro256PlusPlus::seed_from_u64(request.seed);
    optimize(instance, random, &mut listener, &mut stop, &config.expl_cfg, &config.cmpr_cfg, None)?;

    let Some(best) = listener.best else {
        return Ok(Answer { width: None, placements: vec![] });
    };
    let solution = export(&best, start);
    let placements = solution
        .layout
        .placed_items
        .iter()
        .map(|placed| Placement {
            item: placed.item_id,
            x: f64::from(placed.transformation.translation.0) - request.margin(),
            y: f64::from(placed.transformation.translation.1) - request.margin(),
            angle: request.angle(placed.transformation.rotation.into()),
        })
        .collect();
    Ok(Answer { width: Some(f64::from(solution.strip_width) - 2.0 * request.margin()), placements })
}

fn answer() -> Result<Answer> {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).context("the request is not text")?;
    lay(&serde_json::from_str(&text).context("the request does not have the expected form")?)
}

fn main() {
    let line = match answer() {
        Ok(answer) => json!(answer),
        Err(error) => json!({"error": format!("{error:#}")}),
    };
    println!("{line}");
}
