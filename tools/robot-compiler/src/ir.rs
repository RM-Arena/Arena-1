//! SI units. Quaternions are scalar-first, and all transforms are parent from child.
use serde::Serialize;
use serde_json::Value;

pub type Vec3 = [f64; 3];
pub type Mat3 = [Vec3; 3];
pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn scale(a: Vec3, k: f64) -> Vec3 {
    a.map(|v| v * k)
}
pub fn add(a: Vec3, b: Vec3) -> Vec3 {
    std::array::from_fn(|i| a[i] + b[i])
}
pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    add(a, scale(b, -1.))
}
pub fn unit(a: Vec3) -> Result<Vec3, String> {
    let l = dot(a, a).sqrt();
    if !l.is_finite() || l < 1e-12 {
        return Err("zero or invalid axis".into());
    }
    Ok(scale(a, 1. / l))
}
pub fn cross([x, y, z]: Vec3, [a, b, c]: Vec3) -> Vec3 {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Pose {
    pub pos: Vec3,
    pub quat: [f64; 4],
}
impl Default for Pose {
    fn default() -> Self {
        Self {
            pos: [0.; 3],
            quat: [1., 0., 0., 0.],
        }
    }
}
impl Pose {
    pub fn new(pos: Vec3, quat: [f64; 4]) -> Result<Self, String> {
        let n = quat.iter().map(|x| x * x).sum::<f64>().sqrt();
        if !n.is_finite() || n < 1e-12 {
            return Err("invalid quaternion".into());
        }
        Ok(Self {
            pos,
            quat: quat.map(|q| q / n),
        })
    }
    pub fn rotation(axis: Vec3, angle: f64) -> Self {
        let (s, c) = (angle * 0.5).sin_cos();
        let [x, y, z] = scale(axis, s);
        Self {
            pos: [0.; 3],
            quat: [c, x, y, z],
        }
    }
    pub fn compose(self, b: Self) -> Self {
        let [w, x, y, z] = self.quat;
        let [r, i, j, k] = b.quat;
        Self {
            pos: self.point(b.pos),
            quat: [
                w * r - x * i - y * j - z * k,
                w * i + x * r + y * k - z * j,
                w * j - x * k + y * r + z * i,
                w * k + x * j - y * i + z * r,
            ],
        }
    }
    pub fn rotate(self, v: Vec3) -> Vec3 {
        let [w, x, y, z] = self.quat;
        let t = scale(cross([x, y, z], v), 2.);
        add(add(v, scale(t, w)), cross([x, y, z], t))
    }
    pub fn point(self, v: Vec3) -> Vec3 {
        add(self.pos, self.rotate(v))
    }
    pub fn inverse(self) -> Self {
        let [w, x, y, z] = self.quat;
        let mut p = Self {
            pos: [0.; 3],
            quat: [w, -x, -y, -z],
        };
        p.pos = p.rotate(scale(self.pos, -1.));
        p
    }
}

#[derive(Debug, Serialize)]
pub struct Inertial {
    pub pose: Pose,
    pub mass: f64,
    pub inertia: Mat3,
}
#[derive(Debug, Serialize)]
pub struct Joint {
    pub name: String,
    pub kind: String,
    pub pos: Vec3,
    pub axis: Vec3,
    pub range: Option<[f64; 2]>,
    pub stiffness: f64,
    pub damping: f64,
    pub armature: f64,
    pub velocity: Option<f64>,
}
impl Joint {
    pub fn motion(&self, q: f64) -> Pose {
        if self.kind == "slide" {
            return Pose {
                pos: scale(self.axis, q),
                ..Default::default()
            };
        }
        let mut r = Pose::rotation(self.axis, q);
        r.pos = sub(self.pos, r.rotate(self.pos));
        r
    }
}
#[derive(Debug, Serialize)]
pub struct Geom {
    pub name: String,
    pub class: String,
    pub kind: String,
    pub pose: Pose,
    pub size: Vec<f64>,
    pub mesh: Option<String>,
    pub margin: f64,
    pub fromto: Option<[f64; 6]>,
}
#[derive(Debug, Serialize)]
pub struct Site {
    pub name: String,
    pub pose: Pose,
    pub size: Vec<f64>,
}
#[derive(Debug, Serialize)]
pub struct Actuator {
    pub name: String,
    pub joint: String,
    pub gear: f64,
    pub user: Vec<f64>,
}
#[derive(Debug, Serialize)]
pub struct Link {
    pub name: String,
    pub class: String,
    pub parent: Option<usize>,
    pub pose: Pose,
    pub joint: Option<Joint>,
    pub inertial: Option<Inertial>,
    pub geoms: Vec<Geom>,
    pub sites: Vec<Site>,
}
#[derive(Debug, Serialize, Default)]
pub struct Model {
    pub links: Vec<Link>,
    pub actuators: Vec<Actuator>,
    pub couplings: Vec<(String, String, f64)>,
    pub meta: Value,
}
impl Model {
    pub fn poses(&self) -> Vec<Pose> {
        let mut poses: Vec<Pose> = Vec::with_capacity(self.links.len());
        for l in &self.links {
            poses.push(l.parent.map_or(l.pose, |p| poses[p].compose(l.pose)));
        }
        poses
    }
}
