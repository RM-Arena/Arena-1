//! Deliberately small, closed subset. Geometry is never inferred from a visual mesh.
use crate::ir::*;
use roxmltree::{Document, Node, ParsingOptions};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
type N<'a> = Node<'a, 'a>;
type R<T> = Result<T, String>;
fn children<'a>(n: N<'a>, tag: &'static str) -> impl Iterator<Item = N<'a>> {
    n.children().filter(move |c| c.has_tag_name(tag))
}
fn one<'a>(n: N<'a>, tag: &'static str) -> R<N<'a>> {
    let mut it = children(n, tag);
    let item = it
        .next()
        .ok_or_else(|| format!("missing <{tag}> in {}", n.tag_name().name()))?;
    if it.next().is_some() {
        return Err(format!(
            "multiple <{tag}> elements in {}",
            n.tag_name().name()
        ));
    }
    Ok(item)
}
fn attr<'a>(n: N<'a>, key: &str) -> R<&'a str> {
    n.attribute(key)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("<{}> needs {key}", n.tag_name().name()))
}
fn nums(s: &str) -> R<Vec<f64>> {
    s.split_whitespace()
        .map(|v| {
            v.parse::<f64>()
                .ok()
                .filter(|n| n.is_finite() && n.abs() <= 1e12)
                .ok_or_else(|| format!("invalid number {v}"))
        })
        .collect()
}
fn vecn<const D: usize>(s: &str) -> R<[f64; D]> {
    nums(s)?
        .try_into()
        .map_err(|_| format!("expected {D} numbers, got {s}"))
}
fn scalar(s: &str) -> R<f64> {
    Ok(vecn::<1>(s)?[0])
}
fn number(n: N, key: &str) -> R<f64> {
    scalar(n.attribute(key).unwrap_or("0"))
}
fn v3(n: N, key: &str) -> R<Vec3> {
    vecn(n.attribute(key).unwrap_or("0 0 0"))
}
fn origin(n: N) -> R<Pose> {
    let Some(o) = children(n, "origin").next() else {
        return Ok(Pose::default());
    };
    let [x, y, z] = v3(o, "rpy")?;
    let mut p = Pose::rotation([0., 0., 1.], z)
        .compose(Pose::rotation([0., 1., 0.], y))
        .compose(Pose::rotation([1., 0., 0.], x));
    p.pos = v3(o, "xyz")?;
    Ok(p)
}
fn pose(n: N, angle: f64) -> R<Pose> {
    if ["euler", "quat", "axisangle", "xyaxes", "zaxis"]
        .iter()
        .filter(|k| n.has_attribute(**k))
        .count()
        > 1
        || n.has_attribute("zaxis")
        || n.has_attribute("xyaxes")
    {
        return Err("use a single orientation: quat, euler or axisangle".into());
    }
    let mut p = if let Some(s) = n.attribute("euler") {
        let [x, y, z] = vecn::<3>(s)?.map(|x| x * angle);
        Pose::rotation([1., 0., 0.], x)
            .compose(Pose::rotation([0., 1., 0.], y))
            .compose(Pose::rotation([0., 0., 1.], z))
    } else if let Some(s) = n.attribute("axisangle") {
        let [x, y, z, a] = vecn(s)?;
        Pose::rotation(unit([x, y, z])?, a * angle)
    } else {
        Pose::new([0.; 3], vecn(n.attribute("quat").unwrap_or("1 0 0 0"))?)?
    };
    p.pos = v3(n, "pos")?;
    Ok(p)
}
fn inertia(mass: f64, pose: Pose, [xx, yy, zz, xy, xz, yz]: [f64; 6]) -> R<Inertial> {
    let inertia = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
    if mass <= 0.
        || xx <= 0.
        || xx * yy <= xy * xy
        || dot(inertia[0], cross(inertia[1], inertia[2])) <= 0.
    {
        return Err("mass must be positive and inertia positive definite".into());
    }
    Ok(Inertial {
        mass,
        pose,
        inertia,
    })
}
fn check_geom(mut g: Geom) -> R<Geom> {
    let count = match g.kind.as_str() {
        "mesh" if g.class != "visual" => {
            return Err("mesh collision forbidden: provide primitive colliders".into())
        }
        "mesh" => {
            let file = g.mesh.as_ref().ok_or("missing visual mesh")?;
            if file.is_empty()
                || file.contains([':', '\\'])
                || std::path::Path::new(file).components().any(|c| {
                    !matches!(
                        c,
                        std::path::Component::Normal(_) | std::path::Component::CurDir
                    )
                })
            {
                return Err(format!("mesh path must be model-relative: {file}"));
            }
            if g.size.is_empty() {
                g.size = vec![1.; 3]
            }
            3
        }
        "box" => 3,
        "sphere" => 1,
        "cylinder" | "capsule" => 2,
        kind => return Err(format!("unsupported primitive {kind}")),
    };
    if g.size.len() != count || g.size.iter().any(|s| !s.is_finite() || *s <= 0.) || g.margin < 0. {
        return Err(format!("invalid {} dimensions in {}", g.kind, g.name));
    }
    Ok(g)
}

struct Mjcf<'a> {
    model: Model,
    meshes: BTreeMap<&'a str, (&'a str, Vec<f64>)>,
    angle: f64,
}
impl Mjcf<'_> {
    fn body(&mut self, n: N, parent: Option<usize>, depth: usize) -> R<()> {
        if depth > 64 {
            return Err("kinematic chain too deep".into());
        }
        let name = attr(n, "name")?.to_owned();
        let class = n
            .attribute("childclass")
            .or(n.attribute("class"))
            .unwrap_or("")
            .into();
        let mut link = Link {
            name,
            class,
            parent,
            pose: pose(n, self.angle)?,
            joint: None,
            inertial: None,
            geoms: vec![],
            sites: vec![],
        };
        for c in n.children().filter(Node::is_element) {
            let id = c.attribute("name").unwrap_or_default().to_string();
            match c.tag_name().name() {
                "body" => (),
                "freejoint" if parent.is_none() => (),
                "joint" => {
                    let kind = c.attribute("type").unwrap_or("hinge");
                    if kind == "free" && parent.is_none() {
                        continue;
                    }
                    if link.joint.is_some()
                        || !matches!(kind, "hinge" | "slide")
                        || c.has_attribute("ref")
                    {
                        return Err(format!(
                            "{}: one zero-reference hinge or slide per link",
                            link.name
                        ));
                    }
                    let factor = if kind == "hinge" { self.angle } else { 1. };
                    link.joint = Some(Joint {
                        name: attr(c, "name")?.into(),
                        kind: kind.into(),
                        pos: v3(c, "pos")?,
                        axis: unit(vecn(c.attribute("axis").unwrap_or("0 0 1"))?)?,
                        range: c
                            .attribute("range")
                            .map(vecn::<2>)
                            .transpose()?
                            .map(|v| v.map(|x| x * factor)),
                        damping: number(c, "damping")?,
                        stiffness: number(c, "stiffness")?,
                        armature: number(c, "armature")?,
                        velocity: None,
                    });
                }
                "inertial" => {
                    if link.inertial.is_some() {
                        return Err("duplicate inertial".into());
                    }
                    let tensor = if let Some(full) = c.attribute("fullinertia") {
                        vecn(full)?
                    } else {
                        let [x, y, z] = vecn(attr(c, "diaginertia")?)?;
                        [x, y, z, 0., 0., 0.]
                    };
                    link.inertial =
                        Some(inertia(number(c, "mass")?, pose(c, self.angle)?, tensor)?);
                }
                "site" => link.sites.push(Site {
                    name: attr(c, "name")?.into(),
                    pose: pose(c, self.angle)?,
                    size: nums(c.attribute("size").unwrap_or(""))?,
                }),
                "geom" => {
                    let kind = c.attribute("type").unwrap_or("sphere");
                    let mut size = nums(c.attribute("size").unwrap_or(""))?;
                    let mut gpose = pose(c, self.angle)?;
                    let fromto = c.attribute("fromto").map(vecn::<6>).transpose()?;
                    if let Some([x, y, z, a, b, d]) = fromto {
                        if !matches!(kind, "capsule" | "cylinder") || c.has_attribute("pos") {
                            return Err("invalid fromto".into());
                        }
                        let delta = [a - x, b - y, d - z];
                        let axis = unit(delta)?;
                        let half = dot(delta, delta).sqrt() * 0.5;
                        size.truncate(1);
                        size.push(half);
                        let q = if axis[2] < -1. + 1e-12 {
                            [0., 1., 0., 0.]
                        } else {
                            [1. + axis[2], -axis[1], axis[0], 0.]
                        };
                        gpose = Pose::new(add([x, y, z], scale(delta, 0.5)), q)?;
                    }
                    let mesh = if let Some(key) = c.attribute("mesh") {
                        let (file, s) = self
                            .meshes
                            .get(key)
                            .ok_or_else(|| format!("unknown mesh {key}"))?;
                        size = s.clone();
                        Some((*file).into())
                    } else {
                        None
                    };
                    let class = c.attribute("class").unwrap_or_else(|| {
                        if c.attribute("contype") == Some("0")
                            && c.attribute("conaffinity") == Some("0")
                        {
                            "visual"
                        } else {
                            "collision"
                        }
                    });
                    if mesh.is_some() && kind != "mesh" {
                        return Err("mesh reference on non-mesh geometry".into());
                    }
                    link.geoms.push(check_geom(Geom {
                        name: id,
                        class: class.into(),
                        kind: kind.into(),
                        pose: gpose,
                        size,
                        mesh,
                        margin: number(c, "margin")?,
                        fromto,
                    })?);
                }
                tag => return Err(format!("{}: unsupported <{tag}>", link.name)),
            }
        }
        let idx = self.model.links.len();
        self.model.links.push(link);
        for child in children(n, "body") {
            self.body(child, Some(idx), depth + 1)?
        }
        Ok(())
    }
}

fn mjcf(root: N, mut meta: Value) -> R<Model> {
    let compiler = children(root, "compiler").next();
    if compiler.is_some_and(|c| c.attribute("eulerseq").unwrap_or("xyz") != "xyz") {
        return Err("only intrinsic xyz euler is supported".into());
    }
    let angle = match compiler
        .and_then(|n| n.attribute("angle"))
        .unwrap_or("degree")
    {
        "radian" => 1.,
        "degree" => std::f64::consts::PI / 180.,
        _ => return Err("invalid compiler angle".into()),
    };
    let mut meshes = BTreeMap::new();
    for a in children(root, "asset").flat_map(|n| children(n, "mesh")) {
        let key = attr(a, "name")?;
        if meshes
            .insert(
                key,
                (
                    attr(a, "file")?,
                    nums(a.attribute("scale").unwrap_or("1 1 1"))?,
                ),
            )
            .is_some()
        {
            return Err(format!("duplicate mesh {key}"));
        }
    }
    for c in children(root, "custom").flat_map(|n| n.children().filter(Node::is_element)) {
        let name = attr(c, "name")?;
        let val = match c.tag_name().name() {
            "numeric" => {
                let data = nums(attr(c, "data")?)?;
                if data.len() == 1 {
                    json!(data[0])
                } else {
                    json!(data)
                }
            }
            "text" => json!(attr(c, "data")?),
            _ => return Err("only custom numeric/text supported".into()),
        };
        if !meta["rules"][name].is_null() {
            return Err(format!("duplicate custom {name}"));
        }
        meta["rules"][name] = match name {
            "slot" | "rotor_count" | "drone_count" | "armor_count" => {
                let count = val.as_f64().ok_or("integer numeric expected")?;
                if count.fract() != 0. || !(0.0..=u32::MAX as f64).contains(&count) {
                    return Err(format!("invalid integer {name}"));
                }
                json!(count as u32)
            }
            "charge_receiver" | "deploy_allowed" | "transform_allowed" | "speed_module_fixed" => {
                match val.as_f64() {
                    Some(1.) => json!(true),
                    Some(0.) => json!(false),
                    _ => return Err(format!("{name}: use 0 or 1")),
                }
            }
            _ => val,
        };
    }
    let mut p = Mjcf {
        model: Model {
            meta,
            ..Default::default()
        },
        angle,
        meshes,
    };
    let world = one(root, "worldbody")?;
    if world
        .children()
        .any(|c| c.is_element() && !c.has_tag_name("body"))
    {
        return Err("all robot elements must be below chassis".into());
    }
    p.body(one(world, "body")?, None, 0)?;
    for a in children(root, "actuator").flat_map(|n| n.children().filter(Node::is_element)) {
        if !matches!(a.tag_name().name(), "motor" | "velocity" | "position") {
            return Err("unsupported actuator".into());
        }
        let joint = attr(a, "joint")?;
        p.model.actuators.push(Actuator {
            name: a.attribute("name").unwrap_or(joint).into(),
            joint: joint.into(),
            gear: scalar(a.attribute("gear").unwrap_or("1"))?,
            user: nums(a.attribute("user").unwrap_or(""))?,
        });
    }
    for c in children(root, "equality").flat_map(|n| n.children().filter(Node::is_element)) {
        if !c.has_tag_name("joint") {
            return Err("only linear joint equalities supported".into());
        }
        let [a, k, b, d, e] = vecn(attr(c, "polycoef")?)?;
        if [a, b, d, e] != [0.; 4] {
            return Err("nonlinear coupling cannot be lowered".into());
        }
        p.model
            .couplings
            .push((attr(c, "joint1")?.into(), attr(c, "joint2")?.into(), k));
    }
    Ok(p.model)
}

fn urdf_geom(n: N, link: &str) -> R<Geom> {
    let g = one(n, "geometry")?;
    let mut primitives = g.children().filter(Node::is_element);
    let p = primitives.next().ok_or("geometry needs a primitive")?;
    if primitives.next().is_some() {
        return Err("one shape per URDF geometry".into());
    }
    let kind = p.tag_name().name();
    let size = match kind {
        "box" => scale(v3(p, "size")?, 0.5).to_vec(),
        "capsule" | "cylinder" => vec![number(p, "radius")?, number(p, "length")? / 2.],
        "sphere" => vec![number(p, "radius")?],
        "mesh" => nums(p.attribute("scale").unwrap_or("1 1 1"))?,
        _ => return Err(format!("unsupported URDF geometry: {kind}")),
    };
    let class = if n.has_tag_name("visual") {
        "visual"
    } else if link.starts_with("wheel_") && kind == "cylinder" {
        "wheel"
    } else {
        "collision"
    };
    check_geom(Geom {
        name: n.attribute("name").unwrap_or(link).into(),
        class: class.into(),
        kind: kind.into(),
        size,
        pose: origin(n)?,
        margin: 0.,
        mesh: p.attribute("filename").map(str::to_owned),
        fromto: None,
    })
}
fn urdf(root: N, meta: Value) -> R<Model> {
    let mut model = Model {
        meta,
        ..Default::default()
    };
    let mut links = BTreeMap::new();
    let mut parents = BTreeMap::new();
    let mut edges: BTreeMap<&str, Vec<_>> = BTreeMap::new();
    for n in children(root, "link") {
        let key = attr(n, "name")?;
        if links.insert(key, n).is_some() {
            return Err(format!("duplicate link {key}"));
        }
    }
    for n in children(root, "joint") {
        let a = attr(one(n, "parent")?, "link")?;
        let b = attr(one(n, "child")?, "link")?;
        if !links.contains_key(a) || !links.contains_key(b) || parents.insert(b, n).is_some() {
            return Err(format!("invalid tree edge {a} -> {b}"));
        }
        edges.entry(a).or_default().push(b)
    }
    if parents.contains_key("chassis") || !links.contains_key("chassis") {
        return Err("URDF needs a chassis root".into());
    }
    let mut pending = vec![("chassis", None, 0)];
    let mut seen = 0;
    while let Some((name, parent, depth)) = pending.pop() {
        if depth > 64 {
            return Err("kinematic chain too deep".into());
        }
        seen += 1;
        let n = links[name];
        let mut link = Link {
            name: name.into(),
            parent,
            pose: Pose::default(),
            joint: None,
            inertial: None,
            sites: vec![],
            geoms: vec![],
            class: model.meta["links"][name]["class"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        };
        if let Some(&c) = parents.get(name) {
            link.pose = origin(c)?;
            let kind = attr(c, "type")?;
            let key = attr(c, "name")?;
            if kind != "fixed" {
                let ty = match kind {
                    "revolute" | "continuous" => "hinge",
                    "prismatic" => "slide",
                    _ => return Err(format!("unsupported URDF joint type {kind}")),
                };
                let limit = children(c, "limit").next();
                let range = if kind == "continuous" {
                    None
                } else {
                    let l = limit.ok_or_else(|| format!("joint {key} missing limits"))?;
                    Some([scalar(attr(l, "lower")?)?, scalar(attr(l, "upper")?)?])
                };
                let cfg = &model.meta["joints"][key];
                let velocity = limit
                    .and_then(|l| l.attribute("velocity"))
                    .map(scalar)
                    .transpose()?;
                let axis = children(c, "axis")
                    .next()
                    .map(|a| v3(a, "xyz"))
                    .transpose()?
                    .unwrap_or([1., 0., 0.]);
                let damping = children(c, "dynamics")
                    .next()
                    .map(|a| number(a, "damping"))
                    .transpose()?
                    .unwrap_or(0.);
                link.joint = Some(Joint {
                    name: key.into(),
                    kind: ty.into(),
                    pos: [0.; 3],
                    axis: unit(axis)?,
                    range,
                    velocity,
                    damping,
                    stiffness: cfg["stiffness"].as_f64().unwrap_or(0.),
                    armature: cfg["armature"].as_f64().unwrap_or(0.),
                });
                if let Some(m) = children(c, "mimic").next() {
                    if number(m, "offset")? != 0. {
                        return Err("nonzero mimic offset unsupported".into());
                    }
                    model.couplings.push((
                        key.into(),
                        attr(m, "joint")?.into(),
                        scalar(m.attribute("multiplier").unwrap_or("1"))?,
                    ));
                }
            }
        }
        for c in n.children().filter(Node::is_element) {
            match c.tag_name().name() {
                "inertial" => {
                    if link.inertial.is_some() {
                        return Err("duplicate inertial".into());
                    }
                    let i = one(c, "inertia")?;
                    link.inertial = Some(inertia(
                        number(one(c, "mass")?, "value")?,
                        origin(c)?,
                        [
                            number(i, "ixx")?,
                            number(i, "iyy")?,
                            number(i, "izz")?,
                            number(i, "ixy")?,
                            number(i, "ixz")?,
                            number(i, "iyz")?,
                        ],
                    )?);
                }
                "visual" | "collision" => {
                    let mut geom = urdf_geom(c, name)?;
                    if geom.class == "collision" {
                        geom.margin = model.meta["collisions"][&geom.name]["margin"]
                            .as_f64()
                            .unwrap_or(0.);
                    }
                    link.geoms.push(check_geom(geom)?)
                }
                tag => return Err(format!("unsupported URDF link element: {tag}")),
            }
        }
        if let Some(p) = parent {
            if link.joint.is_none()
                && link.inertial.is_none()
                && link.geoms.is_empty()
                && !edges.contains_key(name)
            {
                let key = name.strip_prefix("site_").unwrap_or(name);
                let size = if let Some(s) = model.meta["sites"][key].get("size") {
                    serde_json::from_value(s.clone()).map_err(|e| format!("site {key}: {e}"))?
                } else if key.starts_with("armor_") {
                    vec![
                        0.001,
                        model.meta["rules"]["armor_width_m"]
                            .as_f64()
                            .unwrap_or(0.135)
                            / 2.,
                        model.meta["rules"]["armor_height_m"]
                            .as_f64()
                            .unwrap_or(0.125)
                            / 2.,
                    ]
                } else {
                    vec![0.001]
                };
                model.links[p].sites.push(Site {
                    name: key.into(),
                    pose: link.pose,
                    size,
                });
                continue;
            }
        }
        if let Some(kids) = edges.get(name) {
            for &child in kids.iter().rev() {
                pending.push((child, Some(model.links.len()), depth + 1))
            }
        }
        model.links.push(link);
    }
    if seen != links.len() {
        return Err("cycle or disconnected URDF link".into());
    }
    Ok(model)
}

pub fn parse(xml: &str, toml_text: &str) -> R<Model> {
    let meta: Value = toml::from_str(toml_text).map_err(|e| format!("rmuc.toml: {e}"))?;
    for k in [
        "rules",
        "sites",
        "links",
        "joints",
        "actuators",
        "collisions",
        "migration",
    ] {
        if meta.get(k).is_some_and(|section| !section.is_object()) {
            return Err(format!("rmuc.toml: expected a [{k}] table"));
        }
    }
    let doc = Document::parse_with_options(
        xml,
        ParsingOptions {
            nodes_limit: 20000,
            ..Default::default()
        },
    )
    .map_err(|e| format!("XML: {e}"))?;
    let root = doc.root_element();
    if root
        .descendants()
        .any(|c| c.has_tag_name("include") || c.has_tag_name("attach") || c.has_tag_name("plugin"))
    {
        return Err("includes, plugins and external model references are unsupported".into());
    }
    let mut model = match root.tag_name().name() {
        "mujoco" => mjcf(root, meta)?,
        "robot" => urdf(root, meta)?,
        _ => return Err("expected <mujoco> or <robot>".into()),
    };
    if model.links.first().map(|l| l.name.as_str()) != Some("chassis")
        || model.links[0].joint.is_some()
    {
        return Err("expected chassis root with no constrained joint".into());
    }
    let (mut names, mut joints, mut sites) = (HashSet::new(), HashSet::new(), HashSet::new());
    for l in &model.links {
        if !names.insert(&l.name) {
            return Err(format!("duplicate link {}", l.name));
        }
        if let Some(j) = &l.joint {
            if !joints.insert(j.name.as_str())
                || j.range.is_some_and(|r| r[0] >= r[1])
                || [j.damping, j.stiffness, j.armature]
                    .iter()
                    .any(|v| !v.is_finite() || *v < 0.)
                || j.velocity.is_some_and(|v| v <= 0.)
            {
                return Err(format!("duplicate or invalid joint {}", j.name));
            }
        }
        for s in &l.sites {
            if !sites.insert(&s.name) || s.size.iter().any(|v| !v.is_finite() || *v <= 0.) {
                return Err(format!("duplicate or invalid site {}", s.name));
            }
        }
    }
    if let Some(table) = model.meta["actuators"].as_object() {
        for (key, a) in table {
            model.actuators.push(Actuator {
                name: key.clone(),
                joint: key.clone(),
                gear: a["gear"].as_f64().unwrap_or(1.),
                user: serde_json::from_value(a["user"].clone())
                    .map_err(|e| format!("actuator {key}: {e}"))?,
            })
        }
    }
    let mut driven = HashSet::new();
    for a in &model.actuators {
        if !joints.contains(a.joint.as_str())
            || !driven.insert(&a.joint)
            || a.gear <= 0.
            || !a.gear.is_finite()
            || a.user.iter().any(|x| !x.is_finite())
        {
            return Err(format!(
                "unresolved, duplicate or invalid actuator {}",
                a.name
            ));
        }
    }
    for (a, b, k) in &model.couplings {
        let jaw = a
            .strip_suffix("_jaw_1")
            .zip(b.strip_suffix("_jaw_0"))
            .or_else(|| b.strip_suffix("_jaw_1").zip(a.strip_suffix("_jaw_0")));
        if !jaw.is_some_and(|(x, y)| x == y)
            || *k != -1.
            || !joints.contains(a.as_str())
            || !joints.contains(b.as_str())
        {
            return Err(format!("unsupported coupling: {a}, {b}"));
        }
    }
    Ok(model)
}
